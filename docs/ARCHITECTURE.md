# InterviewAI — Target Architecture

Status: design, approved direction. Interview is **text-only** for now (voice is a later adapter).
LLM: **Groq only**. Embeddings: **Gemini** (`gemini-embedding-001`, 768-dim).

---

## 1. Principles

1. **Right store for the right job.** Postgres = system of record + vectors + full text. Neo4j = skill/knowledge relationships. Redis = queues, cache, rate limits. Object storage = files.
2. **Nothing the user sees is ungrounded.** Every question and every "correct answer" is traceable to a source chunk, or it is not shown.
3. **Everything slow is a job.** Parsing, extraction, embedding, generation, scoring, report rendering run in workers with progress events; HTTP never blocks on an LLM.
4. **Every row belongs to a user.** Ownership is enforced in one place (repository layer + Postgres RLS as a backstop).
5. **LLM output is untrusted input.** Always schema-validated (Zod), retried with repair, and logged with prompt version.
6. **Measurable.** Structured logs, traces, per-call LLM cost/latency, eval harness for prompts and retrieval.

---

## 2. System overview

```
                      ┌────────────────────────── React SPA (Vite) ──────────────────────────┐
                      │ Auth · Onboarding · Profile/Graph · Assessments · Interview · Reports │
                      └───────────────┬───────────────────────────────┬──────────────────────┘
                                REST (JSON)                      SSE (streams, job progress)
                      ┌───────────────▼───────────────────────────────▼──────────────────────┐
                      │                       API (Express, stateless)                        │
                      │ authn/z · validation · rate-limit · idempotency · request-id · OpenAPI │
                      └──┬───────────┬────────────┬─────────────┬───────────────┬─────────────┘
                         │           │            │             │               │
                  ┌──────▼─────┐ ┌───▼────┐ ┌─────▼─────┐ ┌─────▼──────┐ ┌──────▼───────┐
                  │ PostgreSQL │ │ Neo4j  │ │   Redis   │ │ Object     │ │  Groq (LLM)  │
                  │ + pgvector │ │ graph  │ │ BullMQ,   │ │ store      │ │  Gemini      │
                  │ + FTS, RLS │ │        │ │ cache, RL │ │ (S3/MinIO) │ │  (embeddings)│
                  └──────▲─────┘ └───▲────┘ └─────▲─────┘ └────────────┘ └──────▲───────┘
                         │           │            │                              │
                      ┌──┴───────────┴────────────┴──────────────────────────────┴──┐
                      │                    Workers (BullMQ consumers)                 │
                      │ resume · jd · graph · ingest · embed · generate · score · report │
                      └───────────────────────────────────────────────────────────────┘
```

Modular monolith, not microservices: one deployable codebase with strict module boundaries
(`modules/<name>/{routes,service,repo,jobs,schemas}`), API and workers started as separate processes from the same image. Split a module out only when it has a real scaling reason.

---

## 3. Modules and the user journey

### 3.1 Identity & access
- Email + password (argon2id), optional Google OAuth.
- Short-lived access JWT (15 min) + rotating refresh token in `httpOnly; Secure; SameSite` cookie, refresh tokens stored hashed with reuse detection.
- Email verification, password reset, account deletion/export (GDPR-style: deletes Postgres rows, Neo4j subgraph, vectors, files).
- Rate limiting per IP and per user (Redis), CORS allow-list, Helmet, CSRF protection for cookie flows.
- Postgres RLS: `app.user_id` set per request transaction; policies on every user-owned table.

### 3.2 Ingestion (resume + JD)
1. Upload → object storage (not local disk; virus/size/MIME check; content-hash dedupe).
2. Job `resume.parse`: PDF text via pdf-parse, **OCR fallback** for scanned PDFs, DOCX supported.
3. Job `resume.extract`: Groq structured extraction → Zod schema → versioned `structured_data`.
4. JD accepted as paste, file, or URL; job `jd.extract` normalizes role, seniority, must-have / nice-to-have skills, responsibilities, domain.
5. **Skill normalization** against a canonical skill ontology (`skills` table with aliases: "k8s" = "Kubernetes"). This is what makes graph merges and gap analysis reliable.
6. Progress streamed to the UI over SSE.

### 3.3 Onboarding
- Adaptive questionnaire (Groq generates follow-ups from resume + JD gaps; fixed core set): target role/timeline, self-rated proficiency per key skill, learning goals, weekly time, preferred difficulty, weak-area self-report.
- Answers persisted to Postgres (`onboarding_responses`) and merged into Neo4j as `SELF_RATED` edges, distinct from resume `CLAIMED` and assessed `DEMONSTRATED` edges. Confidence-weighted: claimed < self-rated < demonstrated.

### 3.4 Knowledge graph (Neo4j)
```
(User)-[:CLAIMED|SELF_RATED|DEMONSTRATED {level, confidence, source, at}]->(Skill)
(User)-[:WORKED_ON]->(Project)-[:USED_SKILL]->(Skill)
(User)-[:HELD_ROLE]->(Role)-[:USED_SKILL]->(Skill)
(Skill)-[:PREREQUISITE_OF|RELATED_TO|PART_OF]->(Skill)        ← shared ontology
(JobTarget)-[:REQUIRES {importance}]->(Skill)
(User)-[:TARGETS]->(JobTarget)
(Question)-[:TESTS]->(Skill)                                    ← optional mirror for analytics
```
Uses:
- **Gap analysis** = graph traversal (target skills minus demonstrated, with prerequisite chains: you can't have "Kafka Streams" without "Kafka").
- **Mastery state** per skill updated after every assessment (Bayesian/IRT-style estimate with uncertainty; uncertainty drives what to test next).
- **Learning path** = topological order over prerequisites for the weak skills.

### 3.5 RAG & question engine (the core)

**Corpus**
- Curated, licensed sources only: official docs, open textbooks, open-licensed interview/Q&A datasets, user-provided reference material. Each source stores license, URL, version, crawl date.
- Ingestion is an **offline pipeline** (never at request time): fetch → clean → structure-aware chunk (by heading/code block, 300–800 tokens, with overlap + heading breadcrumb) → LLM-assigned skill tags (mapped to the ontology) → embed (Gemini, 768-dim, task type `RETRIEVAL_DOCUMENT`) → store.
- Dedup (MinHash/hash), freshness tracking, re-embed on model change via `embedding_model` column.

**Storage (Postgres)**
- `source_documents`, `chunks(id, doc_id, text, heading_path, skill_ids[], embedding vector(768), tsv tsvector)`.
- HNSW index on embedding; GIN on `tsv`; GIN on `skill_ids`.

**Retrieval (hybrid, per question request: skill, level, role)**
1. Graph step: expand skill → related/prerequisite skills (Neo4j) to widen/narrow scope.
2. Dense search (pgvector, `RETRIEVAL_QUERY` embedding) filtered by skill tags.
3. Sparse search (Postgres FTS / BM25-style) for exact terms (APIs, flags, acronyms).
4. Reciprocal-rank fusion of both lists.
5. **Rerank** top ~30 → ~6 with an LLM listwise reranker on Groq (cached by query hash).
6. MMR for diversity so questions don't repeat the same passage.

**Generation (grounded)**
- Groq generates question + options/rubric + reference answer **only from the retrieved chunks**, citing chunk IDs.
- Question types: MCQ (single/multi), short answer, code reading/debugging, scenario/system-design, behavioural (STAR rubric).
- **Validation pipeline before a question is stored:**
  1. Schema check.
  2. Faithfulness check: second LLM call verifies every claim in the key is supported by the cited chunks.
  3. Answerability / ambiguity check (independent solve: a separate call answers the question blind; mismatch → reject).
  4. MCQ distractor quality check; near-duplicate check against the bank (embedding similarity).
- Rejected items are logged with reason; prompt versions are tracked.

**Question bank (cache + calibration)**
- Validated questions persist in `questions` with skill, difficulty, type, rubric, source chunk IDs, prompt version, status (`active|retired|flagged`).
- Requests draw from the bank first; generation tops up gaps asynchronously so assessments start instantly.
- Per-question stats (attempts, pass rate, discrimination) calibrate difficulty over time; poor items auto-flag.
- User-reported "bad question" feedback feeds review/retire.
- Exposure control: don't repeat a question for the same user.

**Assessment modes** (all built on one `assessment` engine)
| Mode | Shape |
|---|---|
| Quick quiz | 5–10 Qs on 1–2 skills, untimed, instant feedback |
| Skill test | 10–20 Qs across gap skills (existing flow, now grounded) |
| Exam | Long, timed, mixed types, no feedback until end, proctor-light (tab-focus events logged) |
| Adaptive | Difficulty moves with performance; stops when mastery uncertainty is below threshold |
| Review/Spaced repetition | Resurfaces weak/missed items on a schedule |

**Scoring**
- MCQ deterministic. Short answer / code / scenario: rubric-based LLM grading with Groq, temperature 0, scored per rubric criterion, with key points covered/missed, and a **second-pass check on low-confidence or borderline grades**. Rubric criteria stored so the report can cite them.
- Results update Neo4j mastery edges and `skill_mastery` in Postgres.

### 3.6 Mock interview (text, multi-agent)

Orchestrated by a deterministic state machine (not free-form agent chatter) so interviews are controllable and reproducible.

Agents (each = prompt + persona + tools + memory slice):
| Agent | Role |
|---|---|
| **Moderator/Orchestrator** | Owns the plan and phases (intro → technical → behavioural → role-specific → candidate questions → close); decides which panelist speaks next; enforces time/turn budget |
| **HR panelist** | Motivation, culture, communication, expectations |
| **Technical panelist** | Depth questions from the user's weak/claimed skills; uses RAG for factual grounding of follow-ups |
| **Behavioural panelist** | STAR-structured questions, leadership/conflict/ownership |
| **Hiring manager** | Role fit, scenarios, trade-offs, seniority calibration |
| **Evaluator (silent)** | After each answer: scores content correctness, depth, structure, relevance, and updates a running rubric; never visible to candidate |
| **Follow-up planner (silent)** | Decides probe vs move on based on evaluator output (vague → probe; strong → escalate) |

Per turn: candidate message → Evaluator + Planner (parallel) → Moderator picks speaker → panelist generates question (streamed over SSE) → persisted transcript turn. Context is built from: interview plan, rolling summary, graph facts about the candidate, retrieved chunks (technical agent), and last N turns.

**Text-based "tone / confidence" analysis** (no audio):
- Linguistic signals: hedging ("I think maybe"), filler/uncertainty markers, assertiveness, specificity (numbers, concrete examples), STAR completeness, answer length vs question demand, structure/clarity, sentiment.
- Behavioural signals from the client: response latency, edit/delete ratio, typing bursts, paste detection (flags copied answers).
- Combined into per-answer and overall **communication, confidence, clarity, structure** scores, each with evidence quotes.
- Voice later: Groq-hosted Whisper for STT + prosody features plug into the same `signals` table. Schema is built for it now.

Safety/robustness: prompt-injection resistance in candidate text (candidate content always passed as quoted data), max turn/length limits, session resume after disconnect, idempotent turn submission.

### 3.7 Reporting
- Aggregation job after the interview/assessments: combines mastery graph, test results, interview rubric, communication signals.
- Report content: overall role-fit score (with method explained), per-requirement coverage vs JD, strengths with evidence, weaknesses with evidence, answer-level feedback with better-answer examples, communication/confidence analysis, prioritized learning plan (ordered by prerequisite graph and JD importance, with resources and estimated effort), 30/60/90-day practice plan, progress vs previous attempts.
- Narrative via Groq, but **numbers and evidence come from data, not the LLM**; the LLM only writes prose around computed facts.
- Rendered to **PDF** (headless Chromium from an HTML template, charts as SVG) and stored in object storage; JSON and HTML views available; signed download URLs.

---

## 4. Data model (Postgres, high level)

```
users, auth_identities, refresh_tokens, email_tokens
profiles(user_id, target_role, timeline, goals, prefs)
resumes(user_id, file_key, hash, raw_text, structured_data, version, status)
job_targets(user_id, resume_id, raw_text, structured_data, role, company, status)
gap_analyses(job_target_id, report, graph_snapshot_at)
onboarding_responses(user_id, question_key, answer, asked_at)
skills(id, canonical_name, aliases[], category)            -- ontology (mirrored to Neo4j)
skill_mastery(user_id, skill_id, level, uncertainty, updated_at)
source_documents, chunks                                    -- RAG corpus
questions, question_sources, question_stats, question_reports
assessments(user_id, mode, config, status, started_at, finished_at)
assessment_items, assessment_answers, assessment_scores
interviews(user_id, job_target_id, plan, status)
interview_turns(interview_id, idx, speaker, role, content, signals, latency_ms)
interview_evaluations(turn_id, rubric_scores, evidence)
reports(user_id, kind, source_ids, data, pdf_key, version)
llm_calls(id, purpose, model, prompt_version, tokens_in/out, latency, cost, status)
jobs_audit(...)  audit_log(...)
```
Migrations via a real tool (node-pg-migrate), numbered, reversible, no hard-coded roles.

---

## 5. Cross-cutting

| Concern | Decision |
|---|---|
| Backend | Node 20 + Express, TypeScript-ready (migrate incrementally; JSDoc types now), Zod at every boundary, OpenAPI generated from schemas |
| Queue | Redis + BullMQ, retries with backoff, dead-letter, idempotent job keys, SSE progress |
| LLM layer | Single gateway: model routing, JSON-schema output, repair-retry, token budgeting, response cache, circuit breaker, Groq rate-limit aware queue, cost tracking. Model IDs in config (default `llama3-70b-8192` is deprecated; pick a current Groq model at implementation time and verify structured-output support) |
| Embeddings | Gemini via a gateway with batching, backoff, and a persisted embedding cache; `embedding_model` + `dim` stored per row |
| Observability | Pino JSON logs + request IDs, OpenTelemetry traces, Prometheus metrics, LLM call ledger, Sentry |
| Testing | Vitest + Supertest; Testcontainers for Postgres/Neo4j/Redis; golden-set evals for extraction, retrieval (recall@k, MRR), question faithfulness, grading agreement |
| CI/CD | GitHub Actions: lint, typecheck, test, build images, migration check; Docker multi-stage images |
| Infra | docker-compose for dev (Postgres+pgvector, Neo4j, Redis, MinIO); production on containers behind a reverse proxy/CDN; secrets via env/secret manager |
| Frontend | React + Vite, React Query for server state, route guards, SSE hooks, accessible components, loading/error/empty states everywhere, responsive, light/dark |
| Privacy | PII minimization in LLM prompts, retention policy, encryption at rest for files, user data export/delete |

---

## 6. Delivery order

**Status:** Phases 1 (foundation), 2 (ingestion v2), 3 (onboarding + graph-first questions/reports) 4 (RAG + question bank) and 5 (assessment modes + rubric grading) 6 (multi-agent mock interview) 7 (final report + PDF) and most of 8 (hardening) are implemented and tested. Postgres row-level security is in place too; only load testing is open from Phase 8. Phase 9 (voice etc.) is later.

1. **Foundation** — repo restructure, docker (pgvector, Redis, MinIO), migrations tool, config, logging, error model, auth + RLS, job queue, LLM gateway, test harness, CI.
2. **Ingestion v2** — object storage, resume/JD pipeline as jobs, skill ontology + normalization, SSE progress, gap analysis on graph.
3. **Onboarding + graph v2** — adaptive questionnaire, edge types, mastery model.
4. **RAG** — corpus pipeline, hybrid retrieval, rerank, grounded generation, validation, question bank, evals.
5. **Assessments** — quiz / test / exam / adaptive / review, rubric grading, mastery updates.
6. **Interview** — multi-agent text interview, evaluator, text-signal analysis.
7. **Reporting** — aggregation, narrative, PDF, progress tracking.
8. **Hardening** — load test, security review, a11y, docs, backups.
9. **Later** — voice interview (Whisper STT + prosody), more corpora, team/coach features.

---

## 7. Implementation notes (as built)

**Ingestion pipeline (Phase 2)**
- `POST /api/resume/upload` (PDF/DOCX, type checked by content) stores the file and returns `202 { resume_id, job_id }`. Identical content is deduplicated per user (no repeat LLM cost).
- `POST /api/jobdescription` (pasted text or URL) and `/upload` (PDF/DOCX/TXT) return `202 { jd_id, job_id }`.
- Work runs as tracked jobs (`resume.process`: read → analyse → graph; `jd.process`: fetch → analyse → match). Status, stage and progress live in `processing_jobs`; `GET /api/jobs/:id` and `GET /api/jobs/:id/events` (SSE) expose them. Stages are idempotent, so retries skip finished work. Client errors fail permanently; transient errors are retried with backoff.
- Scanned PDFs fall back to OCR (first 4 pages, tesseract.js). JD URLs are fetched through an SSRF-hardened client (connect-time IP validation, redirect re-validation, size/time caps).
- Skills are canonicalized through the ontology (`skills`, `skill_aliases`; ~290 seed spellings) before they reach the graph, so "ReactJS", "react.js" and "React" are one node.
- Re-uploading a resume **replaces** the user's resume-derived graph data (no stale claims); assessment results (`DEMONSTRATED`) are preserved. Only one resume is "active" in the graph per user.

**Testing**
- `npm test` runs unit tests plus integration tests against an embedded, throwaway PostgreSQL (real migrations, real SQL, real PDF parsing, real HTTP/auth/SSE). The LLM and Neo4j are stubbed. Tests skip themselves if the embedded server cannot start.
- Not covered by automated tests: live Groq calls, Neo4j Cypher, Redis/BullMQ, S3/MinIO, SMTP. These need the real services.

---

## 8. The knowledge-graph rule (non-negotiable)

> **Every time a question is asked or a report is produced, the knowledge graph is consulted.**

How it is enforced (`src/graph/`):

| Piece | Role |
|---|---|
| `consultGraph({ userId, purpose, jdId, refId })` | The only way to read the graph for generation. Fetches the user's graph, builds a context (per-skill mastery, status, evidence, prerequisites, ranked focus list), writes an audit row to `graph_consultations`, and returns a context **stamped** with that consultation. |
| `assertGraphContext(ctx, { userId, purposes })` | Called by every generator. Rejects any context that was not produced by `consultGraph` for that user and purpose. |
| `planQuestions(ctx)` | The **graph decides what is asked**: skills, difficulty, format and reason per slot. The LLM only writes wording for those slots, and its output is validated against the plan. |
| Fail closed | If Neo4j is unreachable, generation/reporting returns `503 GRAPH_UNAVAILABLE`. There is no fallback to Postgres-only data. |
| Audit trail | Each artefact stores its `consultation_id` (tests, gap analyses); each question stores `graph_basis` (why it was asked). `GET /api/graph/consultations` lists the trail. |
| Structural test | `tests/integration/graph-first.test.js` fails if a question/report service stops using the gateway, or if anything outside `src/graph/` builds a context by hand. Every generator is built, so nothing is exempt any more; the report, interview and assessment engines each have a dedicated check. |

Purposes: `onboarding.questions`, `onboarding.followups`, `question.generate`, `interview.question`, `report.gap_analysis`, `report.test_results`, `report.final`.

**Graph model** (all written/read in `src/graph/queries.js`):
`User -[CLAIMED|SELF_RATED|DEMONSTRATED]-> Skill`, `User -[TARGETS]-> JobDescription -[REQUIRES]-> Skill`, `User -[WORKED_ON|HELD_ROLE]-> (Project|Role) -[USED_SKILL]-> Skill`, `Skill -[PREREQUISITE_OF]-> Skill` (shared ontology, ~75 edges, validated for cycles in tests).

**Mastery model** (`mastery.js`): claimed / self-rated / assessed evidence are combined by precision weighting, so a resume claim never outweighs an assessment; assessments decay with a 60-day half-life; uncertainty shrinks as evidence accumulates. Statuses: `missing`, `claimed_unverified`, `self_reported`, `doubtful_claim`, `verified_weak|ok|strong`.

**Consistency:** test results are written to the graph exactly once (`tests.graph_synced_at`, atomic claim, released on failure). If the graph was down at submit time, the results are synced before the next report is built.

**Onboarding:** the skills the user rates and the clarifying follow-up questions are both chosen from graph consultations; answers are written back as `SELF_RATED` edges and goals on the `User` node.

**Not yet automated-tested:** the Cypher in `queries.js` (needs a live Neo4j). Everything around it — context building, planning, enforcement, audit, API behaviour — runs against a real Postgres with the graph reads stubbed.

---

## 9. RAG and the question bank (Phase 4, as built)

**Flow for each test slot** (the graph already decided skill / difficulty / format / why):

```
bank hit?  --yes-->  serve (instant, free; never a question this user has seen)
   |no
   v
retrieve  (embed query -> dense + full-text, skill-filtered -> RRF -> LLM rerank -> MMR)
   v
write     (LLM sees ONLY the passages; must cite them)           -> schema-validated
   v
verify    (independent fact-check; blind-solve for multiple choice) -> reject => retry once
   v
store     (grounded, with citations + licence snapshot)  -> bank
```
If nothing can be grounded: `RAG_GROUNDING=prefer` (default) falls back to a question from model knowledge, stored as `grounded=false` and shown to the user as such; `strict` drops the slot (and fails with `NO_GROUNDING` if too few remain). Switch to `strict` once the corpus covers your target skills.

**Corpus** (`corpus/sources.json`): only openly licensed material; every source records licence, licence URL and attribution, and ingestion warns until a human sets `license_verified`. Hosts are allow-listed (https only). Pipeline (`npm run corpus:ingest`): fetch (SSRF-hardened) -> HTML/markdown cleanup -> heading-aware chunking (soft 500 / hard 800 tokens, small neighbouring sections consolidated, identifiers preserved) -> skill tagging from the ontology -> Gemini embeddings (768-d, re-normalised, cached) -> store. Idempotent; changed documents replace their chunks and **retire the questions grounded in them**.
Starter corpus: 8 sources, 31 documents, ~840 chunks, ~314k tokens (about $0.05 to embed).

**Storage:** embeddings are `real[]` in Postgres. With pgvector installed, an HNSW expression index is used automatically; without it, dense search is an exact cosine in SQL. Measured on a 5,000-chunk corpus: skill-filtered dense search ~44 ms, unfiltered ~340 ms, full-text ~2 ms. Install pgvector (or use the `pgvector/pgvector` Docker image) once the corpus passes roughly 20k chunks. The pgvector branch has not been exercised by tests.

**Quality control:** every generated question passes schema validation, a faithfulness judge and (for multiple choice) a blind solve; users can report questions (`POST /api/test/:id/questions/:i/report`); distinct reports flag a question out of rotation; per-question attempts and score sums accumulate for calibration; identical wording can never be served twice to a user. `npm run corpus:eval` measures retrieval (recall@k, MRR) against `corpus/eval.json`.

**Commands:** `corpus:ingest [-- --dry-run | --only=<id>]`, `corpus:status`, `corpus:check` (live Gemini smoke test), `corpus:eval`.

---

## 10. Assessment engine (Phase 5, as built)

One engine (`src/assessment/`), five modes. Every question in every mode comes from a stamped graph consultation; the graph picks the topic, difficulty and format.

| Mode | Rules |
|---|---|
| **quiz** | 3-10 questions on 1-2 skills (chosen, or the graph's top two). Instant feedback; checking an answer **locks** it. |
| **test** | 10-20 questions across the skills the target role needs most. Feedback at the end. |
| **exam** | 12-25 questions, the longest and strictest format. No feedback until the end, and **no clock**. Focus-loss / paste events are logged (shown to the user, never used to change the score). |
| **adaptive** | One question at a time. After each answer the mastery estimate is updated and the next question targets the skill where one more answer teaches the most (important, uncertain, near the pass/fail boundary); difficulty tracks the estimate and the last result. Stops at the cap, or once the skills that matter are estimated confidently (after a minimum of 5). Every `next` consults the graph. |
| **review** | Spaced repetition (SM-2 style) over questions the user previously missed: 1 day after a miss, then 3 d, 7 d, then x ease; graduates at 60 days; a lapse resets. Instant feedback. |

**Rubric grading** (`grading.js`): multiple choice is deterministic. For short answers the LLM judges each rubric criterion (yes / partial / no, with a quote) and lists factual contradictions; **the score is computed** from those judgments (mean credit x 10, minus a capped penalty per contradiction), not invented by the model. Borderline results (3.5-6.5) get an independent second pass and are averaged; strong disagreement is flagged `low_confidence`. Empty answers score 0 without an LLM call. Candidate text is delimited and labelled as data. **If the grader is unavailable the submit fails (502/503) and the test stays open; no score is ever fabricated**, and a retry only re-grades what is still ungraded.

**Lifecycle API:** `POST /api/test/generate {jd_id, mode, count?, skills?}`, `GET /:id`, `POST /:id/answer`, `POST /:id/check/:i` (quiz/review), `POST /:id/next` (adaptive), `POST /:id/events` (exam), `POST /:id/submit`, `GET /:id/results`, `GET /api/test/modes`, `GET /api/review/summary`.

**Pipeline on submit:** grade -> question statistics -> write results to the knowledge graph (exactly once) -> graph-backed report.

**Nothing is timed:** no assessment has a time limit, expiry or countdown.

**Known limits:** two simultaneous `check` calls for the same question can grade it twice; grading quality depends on the rubric key points stored with each bank question and has not been measured against live models (add a grading eval set).

---

## 11. Multi-agent mock interview (Phase 6, as built; text only)

`src/interview/`. A deterministic **moderator state machine** runs the conversation; the LLM only writes what each panelist says and judges the candidate's answers.

**Phases and speakers:** intro (Morgan, interview lead) -> warm-up (Priya, HR) -> technical (Alex) -> behavioural (Sam) -> role fit (Jordan, hiring manager) -> candidate's questions (Morgan invites, Jordan answers) -> close (Morgan). The question budget (6-24, default 12) is split across the question phases (technical gets the most). There is no timer.

**Agents:**
| Agent | How |
|---|---|
| Panelists (HR, technical, behavioural, hiring manager) | LLM, one question or follow-up per turn, in persona |
| Evaluator (silent) | LLM; scores relevance, correctness, depth, structure, clarity, with strengths, gaps and quoted evidence. The candidate never sees it |
| Follow-up planner | **Deterministic code** (`policy.js`): probe once per topic when an answer is shallow / wrong / evasive / off-topic, else move on; probes use up the phase's question budget |
| Moderator | Scripted (opening, invitation for questions, closing) |
| Summariser | LLM, writes prose around numbers computed in code; falls back to a rule-based summary |

**Knowledge-graph rule:** every question consults the graph first (`interview.question`), the report consults it again (`report.interview`). Technical topics and difficulty come from the same engine as adaptive assessments (graph focus + in-interview performance). Technical questions and their evaluation are grounded with RAG reference passages when the corpus has them. At the end, per-skill scores are written to the graph as `DEMONSTRATED` edges (source `interview`), exactly once, and the results are compared with what the graph already believed (gap closed / claimed but weak / strength confirmed ...).

**Text-based communication indicators** (`communication.js`, deterministic, with evidence): confidence (hedging vs assertive ownership), clarity (sentence length, fillers, repetition), specificity (numbers and technical terms), completeness, "I" vs "we" ownership, and informational hints (response time, paste). They analyse what was typed; they are **not** voice or tone-of-voice analysis, and the UI says so. Voice would plug into the same `signals` structure later.

**Scoring:** per-answer composite weighted by phase; overall = technical 40%, behavioural 25%, role fit 20%, communication 15% (re-normalised over what was assessed); per-skill and per-competency breakdowns; first-half vs second-half trend.

**Reliability:**
- The candidate's answer is saved before anything else; whose turn it is flips atomically, so overlapping sends are rejected (`NOT_YOUR_TURN`).
- If a panelist turn cannot be generated (LLM or graph down) the interview waits (`awaiting: panelist`) and `POST /:id/continue` retries without duplicating anything.
- If the evaluator is down, answers are kept unscored and re-evaluated at the end. If it is still down then, finishing fails (502) and can be retried. **No score is ever invented.**
- Panelist turns and the state change are written in one transaction.
- Candidate text is always quoted as data in every prompt.

**API:** `POST /api/interview/start {jd_id, max_questions?}`, `GET /api/interview[/:id]`, `POST /:id/message {content, client_signals?}`, `POST /:id/continue`, `POST /:id/end`, `GET /:id/results`.

**Known limits:** replies arrive whole (no token streaming yet); persona quality and evaluator calibration have only been exercised against stub models, so they need a pass against live Groq.

---

## 12. Final report (Phase 7, as built)

`src/report/`. `POST /api/report {jd_id}` builds an immutable snapshot (table `reports`); `GET /api/report[/:id]` reads it; `GET /api/report/:id/pdf` downloads the same snapshot as a PDF. Later reports for the same job description are compared with the previous one (progress).

**Knowledge-graph rule:** `generate` calls `consultGraph('report.final')` first and asserts the context; if the graph is down it fails with 503 and writes nothing. The consultation is linked to the stored report.

**Where each part comes from**
| Part | Source |
|---|---|
| Readiness 0-100 | Importance-weighted (must-have 3, nice-to-have 1) average of the mastery level of every required skill from the graph; missing = 0. Blended 80/20 with the mock-interview score when one exists. **Computed, never written by an LLM** |
| Verdict | Bands: >=80 ready, >=65 nearly ready, >=45 developing, else early stage. A clearly missing must-have (level < 4) caps it at "developing" |
| Confidence | low / medium / high from how much of the required-skill weight is verified by assessments and whether an interview exists. A resume-only score says so |
| Strengths / gaps | Same per-skill rows; gaps classified missing / weak / unverified |
| Assessments | Completed tests for this job description, per-skill averages across attempts |
| Interview | Latest completed interview's results (dimensions, communication, graph insights) |
| Study plan | **Deterministic** from the graph's focus ranking and prerequisite edges (weak foundations first), sized by the user's weekly hours and timeline into three phases; what does not fit is listed as "later". Reading links come from the RAG corpus when it has them |
| Commentary | Groq writes the summary / priorities / next steps around the finished numbers; schema-validated; on failure a rule-based text is used and labelled |
| Progress | Readiness delta and per-skill movement (1+ level) against the previous report |

**PDF:** pdfkit (pure JavaScript, no browser binary on the server). Built-in fonts only, so non-Latin text is replaced with "?". Rendered from the stored snapshot, so web and PDF always agree. Downloaded through the authenticated API as a blob.

**Known limits:** the PDF layout has been checked as extracted text, not eyeballed on a rendered page; no emailed or shareable-link delivery; non-Latin names do not render in the PDF; reading links depend on the corpus having been ingested.

---

## 13. Hardening and operations (Phase 8, as built)

**Security invariants (tests/security.test.js):** every mounted `/api` route except health and the public auth endpoints is enumerated from the running app and must answer 401 without a token, so a new route cannot be left open by accident. Forged/malformed tokens, security headers (HSTS, nosniff, no `X-Powered-By`), JSON 404 without internals and the 1 MB body limit are asserted too. Ownership of every id a client sends is enforced with `assertOwns` or an `AND user_id = $n` query (cross-user tests in api/graph/assessment/interview/report suites).

**Housekeeping (`src/maintenance/sweeper.js`):** runs 1 minute after start and every 6 hours in the API process; a Postgres advisory lock lets only one instance sweep. It deletes expired refresh/email tokens (7 days after expiry), abandons interviews nobody answered in 7 days, removes tests nobody answered in 30 days, and prunes LLM-ledger rows older than 90 days. It never touches anything a user answered or was scored on. Interviews with answers stay open for their owner to finish.

**Data portability and erasure:** `GET /api/auth/me/export` returns everything held about the user as JSON (no credentials or tokens); `DELETE /api/auth/me` erases Neo4j first, then Postgres.

**Backups:** `npm run backup` writes a compressed `pg_dump` custom-format file to `backups/`; `npm run backup:restore -- <file> --yes` restores it (then `npm run migrate`). Needs the PostgreSQL client tools on PATH. Neo4j is derived data: its content comes from resumes, job descriptions, self-ratings and assessment/interview scores that live in Postgres. There is no one-command graph rebuild yet; until there is, back up Neo4j with its own dump tooling too.

**Accessibility:** the frontend lint now includes `jsx-a11y` and actually covers `.jsx` files (the earlier config silently skipped them). It found and fixed: the resume drop zone was not reachable by keyboard, and two form labels were not tied to their inputs.

**Not done, and why**
- *Load testing.* Needs a realistic deployment (Redis queue, Neo4j, a Groq key) to mean anything; none of those run here.
- *Manual assistive-technology testing* (screen reader) and colour-contrast measurement.

### 13.1 Row-level security (as built)

Migration 016 turns on **forced** row-level security with an `owner_isolation` policy on every user-owned table (resumes, job descriptions, gap analyses, tests, processing jobs, profiles, self-ratings, graph consultations, question exposure/reports, review items, interviews, reports). Child tables (test answers/scores/events, interview turns/evaluations) inherit visibility from their parent row. Policies compare the row owner with `app_user_id()` and apply `WITH CHECK` as well, so a user cannot insert rows for someone else, write into someone else's parent, or hand a row away. Not covered, on purpose: `users`, `refresh_tokens`, `email_tokens` (looked up before any user is known) and `llm_calls` (a system ledger without content).

**How the database learns who is asking** (`src/db/rls.js`): `requireAuth` runs the rest of the request inside `runAsUser(id)` (AsyncLocalStorage). The pool is wrapped so every checkout sets `app.user_id` first and resets it on release, including connections used for transactions. Background jobs look their row up with `runAsSystem` and then work as the job's owner. The sweeper is the only other system caller. Upload routes re-establish the scope after multer, which breaks async context (a test fails without it). **Outside any scope the default is deny.**

**Requirements for deployment**
- Connect as an ordinary role: superusers and roles with `BYPASSRLS` skip RLS entirely. The server warns at start-up if its role does.
- The role that runs migrations may be the same ordinary role (FORCE applies policies to the table owner too).
- `RLS_UNSCOPED=system` exists only so tests can insert fixtures; the config refuses it in production.

**Tests:** the whole integration suite now runs as a non-superuser role, so every request path is proven to carry its scope; `tests/integration/rls.test.js` additionally runs with deny-by-default and checks the policies directly, cross-user reads/updates/deletes/inserts, connection hygiene, concurrent transactions, jobs, uploads and a guard that fails if a new `user_id` table is added without RLS.

**Cost:** each query now takes one extra round trip to set the scope (the reset is not waited for). Measure under real load before tuning; a per-request pinned connection is the alternative if it matters.

---

## 14. Learning from real use, coding practice and the design round (Phase 10, as built)

Three features added after hardening; the full account is in `docs/PROJECT_STATE.md` sections 14 to 18.

- **Calibration** (`src/calibration/`): per-answer evidence, flagging and retirement from reports and statistics, observed difficulty relative to each person's own level, moderator locks, a moderation log, admin API.
- **Coding practice** (`src/coding/`): SQL in a SQLite-WebAssembly worker sandbox; Python in a CPython-on-WASI sandbox (installed separately); hidden tests; problems are served only after their reference solution passes their own tests; first pass written to the graph once.
- **System design round** (`src/design/`): in-app diagram editor, deterministic diagram analysis, rubric judged by the model with quoted evidence and scored in code.

All three follow the graph-first rule (`coding.practice` and `design.round` are consultation purposes, fail closed, guarded by `tests/integration/graph-first.test.js`) and the row-level-security rule (`coding_attempts`, `design_rounds` and `question_attempts` carry owner policies).

---

## 15. Evaluation, product features and operations (Phase 11, as built)

Live-model evaluation on fixed golden sets (`npm run eval:llm`), corpus coverage and job-targeted retrieval, per-user daily token budget in the LLM gateway, a progress dashboard, study reminders, comparison of jobs, resume feedback, shareable reports (hash-only tokens, expiry, revocation), a load test, frontend tests with an automated accessibility audit, and CI. Details and measured results: `docs/PROJECT_STATE.md` section 19. Everything that asks a question or writes a report still consults the graph first (resume feedback uses `report.gap_analysis`, comparison uses `report.final`).
