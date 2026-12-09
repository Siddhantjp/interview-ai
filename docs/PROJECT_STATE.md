# InterviewAI: complete project record

*Snapshot as of 2026-10-30. This is the "everything we have built, decided, found and still owe" document. `docs/ARCHITECTURE.md` is the design reference (principles, module design, as-built notes per phase); this file is the full record: what exists, where it lives, how it behaves, what was verified, what was never verified, and what you still have to do.*

Contents

1. [What the product is](#1-what-the-product-is)
2. [Decisions you made](#2-decisions-you-made)
3. [The user journey, end to end](#3-the-user-journey-end-to-end)
4. [Technology stack](#4-technology-stack)
5. [Repository map](#5-repository-map)
6. [Database (PostgreSQL)](#6-database-postgresql)
7. [Knowledge graph (Neo4j) and the graph-first rule](#7-knowledge-graph-neo4j-and-the-graph-first-rule)
8. [Identity, security and privacy](#8-identity-security-and-privacy)
9. [Ingestion: resume and job description](#9-ingestion-resume-and-job-description)
10. [Onboarding](#10-onboarding)
11. [RAG and the question bank](#11-rag-and-the-question-bank)
12. [Assessment engine (quiz, test, exam, adaptive, review)](#12-assessment-engine)
13. [Multi-agent mock interview](#13-multi-agent-mock-interview)
14. [Final report and PDF](#14-final-report-and-pdf)
15. [Hardening and operations](#15-hardening-and-operations)
16. [API reference](#16-api-reference)
17. [Frontend](#17-frontend)
18. [Configuration (environment variables)](#18-configuration-environment-variables)
19. [Running it](#19-running-it)
20. [Tests](#20-tests)
21. [Bugs found by testing, and how they were fixed](#21-bugs-found-by-testing-and-how-they-were-fixed)
22. [Verified vs never verified](#22-verified-vs-never-verified)
23. [What you still need to do](#23-what-you-still-need-to-do)
24. [Known limits and future work](#24-known-limits-and-future-work)
25. [Delivery history](#25-delivery-history)

---

## 1. What the product is

InterviewAI helps a person find out whether they are ready for a specific job and gets them there.

The flow you described: the user logs in, uploads a resume and a job description, answers a few onboarding questions, and a **knowledge graph of what they know is built in Neo4j** (details in Postgres). A **RAG system** then supplies the material for **quizzes, tests and exams**. Later a **panel of AI interviewers** runs a mock interview, assessing content, tone and confidence. At the end the user gets a **downloadable report**: how relevant they are to the job and role, what they are good at, what to practise, and what to learn.

The bar you set: *"the project should be like a product in all, no flaws"*, *"product level architecture, no compromise in anything"*.

## 2. Decisions you made

| Decision | Detail |
|---|---|
| Interview is **text only** for now | Voice comes later. Tone and confidence are therefore estimated from the **text** (hedging, filler words, specificity, ownership, structure), and the UI says plainly that this is not voice analysis. |
| **Groq only** for LLM work | No other LLM provider. Default models: `openai/gpt-oss-20b` for extraction and generation, `llama-3.3-70b-versatile` as the general model. |
| **Gemini embeddings** | `gemini-embedding-001`, 768 dimensions. |
| Is RAG really needed? | You asked for a web search on this. The conclusion carried into the design: RAG is justified here because questions must be grounded in cited, verifiable sources and be skill-targeted. It is hybrid retrieval, not a plain vector lookup. |
| **No compromise on architecture** | Production-style design: auth, ownership, audit trail, background jobs, observability, tests on a real database. |
| **Hard rule: the knowledge graph is consulted every time a question is asked or a report is created** | "That is the sole purpose of the knowledge graph." Enforced in code, audited in the database and guarded by tests (section 7). |
| **Assessments are untimed** | No time limits, countdowns, expiry or auto-submit anywhere (quiz, test, exam, adaptive, review, interview). Do not reintroduce timers. |
| Question pool | You left it to me. Chosen: a **curated, openly licensed reference corpus**, embedded and retrieved with hybrid search, from which questions are **generated, verified and stored in a reusable bank**, never scraped live per request. |

## 3. The user journey, end to end

1. **Register / sign in.** Email and password. Email verification and password reset exist.
2. **Resume upload.** PDF or DOCX (with OCR fallback for scans). A background job extracts text and structure, normalises skills and writes the graph.
3. **Job description.** Paste text, give a URL, or upload a file. Another job extracts requirements and runs a gap analysis against the resume.
4. **Onboarding.** A three-step wizard: goals (target role, timeline, weekly hours, level, learning style, concerns), self-ratings on skills (1 to 5), and follow-up questions that the **graph** decides are worth asking. Self-ratings are written to the graph.
5. **Choose a mode.** Quiz (instant feedback), test, exam (strictest, no feedback until the end), adaptive (difficulty follows performance), review (spaced repetition of past misses). All untimed.
6. **Take assessments.** Questions come from the question bank (sourced via RAG). Short answers are graded against a rubric. Scores write back to the graph as `DEMONSTRATED` evidence.
7. **Mock interview.** A moderator and four panelists (HR, technical, behavioural, hiring manager) take the candidate through phases. A silent evaluator scores every answer. Results compare what happened with what the graph already believed.
8. **Report.** A readiness score and verdict, strengths, gaps, a prioritised study plan, progress against the previous report, and a PDF download.

Frontend route order: Resume, then Job Description, then Onboarding, then Mode. Plus `/test`, `/interview`, `/report/:id?`.

## 4. Technology stack

**Backend:** Node 24, Express 4 (CommonJS), `pg`, `neo4j-driver`, `zod` (validation), `pino` (logging), `helmet`, `cors`, `express-rate-limit`, BullMQ + `ioredis` (queue; an inline in-process mode exists for development), `@node-rs/argon2` (passwords), `jsonwebtoken`, `multer`, `mammoth` (DOCX), `pdf-parse`, `tesseract.js` (OCR fallback), `html-to-text`, `nodemailer`, `@aws-sdk/client-s3` (optional S3/MinIO storage), `groq-sdk`, `pdfkit` (report PDF), `node-pg-migrate` v9 (SQL migrations).

**Frontend:** React 19, Vite, Tailwind, react-router 7, axios (with an in-memory access token and single-flight refresh), `lucide-react`. Job progress arrives over server-sent events using fetch streaming.

**Datastores:** PostgreSQL (system of record), Neo4j (knowledge graph, derived), Redis (queue and rate limits, optional in dev), local disk or S3/MinIO for uploaded files.

**Tests:** vitest + supertest, with an **embedded real PostgreSQL** started per test file (not a mock). Neo4j, the LLM, Gemini and the retriever are stubbed.

**Docker:** `docker-compose.yml` defines Postgres 16 with pgvector, Neo4j 5 with APOC, Redis 7 and MinIO (application containers behind an opt-in `app` profile).

## 5. Repository map

Everything below is under `D:\SID\PROJECTS\InterviewAI\interview-prep-platform`.

### Top level
| Path | Purpose |
|---|---|
| `README.md` | Quick start (written before the later phases; the env section in it is partly out of date) |
| `.env`, `.env.example` | Configuration. The real `.env` is yours; the example documents every variable |
| `docker-compose.yml` | Local infrastructure |
| `docs/ARCHITECTURE.md` | Design reference and per-phase as-built notes (sections 1 to 13.1) |
| `docs/PROJECT_STATE.md` | This file |
| `backups/` | Created by `npm run backup` (git-ignored) |

### `backend/src`
| Path | Purpose |
|---|---|
| `server.js` | Boots the API: verifies Postgres, optionally Neo4j (+ ontology sync), starts the housekeeping sweeper, graceful shutdown |
| `app.js` | Express app: security headers, CORS, body limits, rate limit, public routes, then `requireAuth` and all authenticated routers |
| `worker.js` | Background worker process (`npm run worker`, needs `QUEUE_MODE=redis`) |
| `config/env.js` | zod-validated configuration; production refuses unsafe settings (inline queue, `RLS_UNSCOPED=system`) |
| `db/postgres.js` | Pool; installs row-level-security scoping; warns if the DB role bypasses RLS |
| `db/rls.js` | `runAsUser`, `runAsSystem`, `scopeToUser`, pool wrapper (section 15) |
| `db/neo4j.js` | Neo4j driver and connection test |
| `lib/errors.js` | `AppError` and helpers (`notFound`, `unauthorized`, `forbidden`, `badRequest`, `unprocessable`) |
| `lib/logger.js` | pino logger |
| `lib/security.js` | token hashing, random tokens |
| `lib/ownership.js` | `assertOwns(table, id, userId)`: missing and foreign rows both give 404 |
| `lib/queue.js` | `enqueue`, handler registry, BullMQ worker, inline mode |
| `lib/redis.js` | Redis connection |
| `lib/storage.js` | Local or S3 file storage |
| `lib/safeFetch.js` | SSRF-hardened fetch (used for JD URLs and corpus ingestion) |
| `middleware/auth.js` | `requireAuth` (sets `req.user`, runs the request as that user in the DB), `requireRole`, `requireTrustedOrigin` |
| `middleware/rateLimit.js` | `apiLimiter` 300/min, `authLimiter` 30 per 15 min, `llmLimiter` |
| `middleware/validate.js` | zod validation for params, query, body |
| `middleware/errorHandler.js` | Uniform JSON errors; stack only outside production |
| `llm/gateway.js` | Every LLM call: schema-validated JSON, retries, ledger row in `llm_calls` |
| `llm/groqClient.js`, `llmInterface.js`, `index.js` | Groq client, interface, wired singleton |
| `graph/context.js` | Builds the graph context: skills, status, mastery, focus ranking, summary |
| `graph/mastery.js` | Mastery estimate (precision-weighted evidence, 60-day half-life) |
| `graph/planner.js` | Decides which skills, difficulty and format to ask (the LLM only writes wording) |
| `graph/service.js` | `consultGraph` and `assertGraphContext` (the gateway) |
| `graph/queries.js` | All Cypher |
| `graph/ontology.js` | Prerequisite ontology sync (about 75 edges) |
| `graph/index.js` | Wired singleton |
| `rag/chunker.js`, `html.js` | Heading-aware chunking (soft 500, hard 800 tokens) and HTML to text |
| `rag/embeddings.js` | Gemini batch embeddings with cache |
| `rag/store.js` | Postgres access for corpus, chunks, dense and full-text search |
| `rag/retrieval.js`, `fusion.js`, `rerank.js` | Hybrid retrieval: dense + full-text, reciprocal-rank fusion, LLM rerank, MMR diversity |
| `rag/tagger.js` | Tags chunks with skills |
| `rag/ingest.js` | Corpus ingestion pipeline |
| `rag/questionWriter.js` | LLM writes questions from retrieved passages |
| `rag/eval.js` | Retrieval evaluation harness |
| `assessment/modes.js` | Mode definitions (all untimed) |
| `assessment/service.js` | Create, serve, check, next, submit, results for every mode |
| `assessment/grading.js` | Rubric grading |
| `assessment/adaptive.js` | Adaptive difficulty |
| `assessment/spaced.js` | SM-2 spaced repetition |
| `interview/panel.js` | Personas, phases, question budgets |
| `interview/service.js` | Moderator state machine and the whole interview lifecycle |
| `interview/policy.js` | Follow-up decisions and scoring aggregation |
| `interview/communication.js` | Text-based communication indicators |
| `interview/agents.js` | LLM prompts for panelists, evaluator, summariser, answers to candidate questions |
| `report/readiness.js` | Readiness score, verdict, confidence, strengths and gaps (pure) |
| `report/plan.js` | Study plan (pure) |
| `report/narrative.js` | LLM commentary with rule-based fallback |
| `report/service.js` | Orchestration; consults the graph (`report.final`) |
| `report/pdf.js` | PDF rendering with pdfkit |
| `maintenance/sweeper.js` | Housekeeping |
| `models/*.js` | Data access: user, resume, jobDescription, processingJob, skill, profile, graphConsultation, question, embeddingCache, assessment, interview, report. `score.js`, `session.js`, `transcript.js` are leftover early-phase files |
| `services/auth.service.js`, `auth.js` | Auth logic (factory) and wired instance |
| `services/documentText.service.js` | PDF/DOCX/OCR text extraction |
| `services/jdSource.service.js` | JD text from paste, URL, file |
| `services/resumeExtraction.service.js`, `jdExtraction.service.js` | LLM structured extraction |
| `services/normalize.js`, `skills.service.js`, `skills.js` | Skill normalisation against the ontology |
| `services/jobs.service.js`, `jobs.js` | Tracked background jobs (status, progress, retry classification) |
| `services/knowledgeGraph.service.js` | Writes resume / JD data into Neo4j |
| `services/graphUpdate.service.js` | Writes demonstrated skills and test results into the graph |
| `services/gapAnalysis.service.js` | Resume against JD gap analysis |
| `services/onboarding.service.js`, `onboarding.logic.js` | Onboarding questions and follow-ups |
| `services/questionBank.service.js`, `questionBank.js` | Question bank (grounded, verified) |
| `services/accountExport.service.js` | Data export |
| `services/userData.service.js` | Account deletion across stores |
| `services/mailer.js` | Email (logs instead of sending when `SMTP_URL` is empty) |
| `services/resumeService.js`, `jobDescriptionService.js`, `testService.js` | Early-phase leftovers |
| `controllers/*`, `routes/*` | HTTP layer for each module |
| `workers/handlers.js` | Job handlers `resume.process`, `jd.process`, `system.ping` |
| `data/skills.seed.json` | Curated skill list with aliases |
| `data/skill-graph.seed.json` | Prerequisite relations |

### `backend/` other
| Path | Purpose |
|---|---|
| `migrations/001` to `016` | SQL migrations (ASCII only) |
| `scripts/migrate.js` | Runs migrations, then seeds skills |
| `scripts/seed-skills.js` | Loads the skill ontology |
| `scripts/corpus.js` | `ingest [--dry-run] [--only id]`, `status`, `check`, `eval` |
| `scripts/backup.js` | `pg_dump` / `pg_restore` wrapper |
| `corpus/sources.json` | The reference corpus manifest (sources, licences, allowed hosts) |
| `corpus/eval.json` | Retrieval evaluation set |
| `tests/` | See section 20 |

### `frontend/src`
`App.jsx` (routes), `main.jsx`, `api/*` (one client per backend area), `auth/tokenStore.js`, `context/AuthContext.jsx` and `SessionContext.jsx`, `components/` (`Layout`, `Navbar`, `AuthCard`, `RouteGuards`), `pages/` (`ResumeUpload`, `JobDescription`, `Onboarding`, `ModeSelect`, `SkillTest`, `MockInterview`, `Report`, and `auth/` screens), `utils/index.js`.

## 6. Database (PostgreSQL)

**Migrations** (all idempotent where possible and ASCII-only, because a non-UTF8 database rejects other characters):

| # | Content |
|---|---|
| 001 to 006 | Baseline: `resumes`, structured data, graph-ingested flag, `job_descriptions`, `gap_analyses`, `tests`, `test_answers`, `test_scores` |
| 007 | `users`, `refresh_tokens` (families, rotation, theft detection), `email_tokens`; `user_id` ownership columns on existing tables |
| 008 | `llm_calls` ledger (purpose, model, prompt version, tokens, latency, attempts, status) |
| 009 | Resume file key and hash (storage, duplicate detection) |
| 010 | `skills`, `skill_aliases`, `processing_jobs`, JD status |
| 011 | `profiles`, `skill_self_ratings`, `graph_consultations` (audit), consultation links, `tests.graph_synced_at` |
| 012 | `corpus_sources`, `corpus_documents`, `corpus_chunks` (embedding as `real[]`, full-text vector, optional HNSW index if pgvector exists), `embedding_cache`, `questions` (unique on skill, type, difficulty, text hash), `question_exposure`, `question_reports` |
| 013 | Assessment modes: `tests.mode/config/started_at`, score criteria / feedback / graded_by / low_confidence, `test_answers.locked`, `test_events`, `review_items`. Timing columns were removed |
| 014 | `interviews`, `interview_turns`, `interview_evaluations` |
| 015 | `reports` |
| 016 | Row-level security: functions `app_user_id()` and `app_is_system()`, forced policies on 18 tables |

**Tables (29):** resumes, job_descriptions, gap_analyses, tests, test_answers, test_scores, users, refresh_tokens, email_tokens, llm_calls, skills, skill_aliases, processing_jobs, profiles, skill_self_ratings, graph_consultations, corpus_sources, corpus_documents, corpus_chunks, embedding_cache, questions, question_exposure, question_reports, test_events, review_items, interviews, interview_turns, interview_evaluations, reports (plus the migration bookkeeping table).

**Dense search:** embeddings are stored as `real[]`. If the pgvector extension exists an HNSW expression index is created; otherwise exact cosine in SQL is used. Measured: about 44 ms for 600 filtered rows and about 340 ms for 5000 unfiltered. Your local Postgres is 18.6 without pgvector, so the SQL fallback is what you would run; the Docker image `pgvector/pgvector:pg16` has it.

## 7. Knowledge graph (Neo4j) and the graph-first rule

**Model.** Nodes: User, Resume, JobDescription, Skill (plus Project, Role, Education carrying `_owner`). Edges: `CLAIMED` (resume says so), `SELF_RATED` (onboarding), `DEMONSTRATED` (assessment or interview result, with `source` and `sessionId`), `TARGETS` (user to job), `REQUIRES` (job to skill, with importance), `PREREQUISITE_OF` (shared ontology).

**Mastery model** (`graph/mastery.js`). Each kind of evidence is a noisy observation of one latent level (0 to 10): a resume claim (weak, wide, capped by years), a self-rating (1 to 5 mapped to 1, 3, 5, 7, 9) and assessment scores (strong, narrow, tighter with more questions, recency weighted with a 60-day half-life, floor 0.15). They are combined by precision weighting, so a resume claim never outweighs a real result. Output: a level and an uncertainty.

**Statuses:** `missing`, `claimed_unverified`, `self_reported`, `doubtful_claim` (on resume but self-rated 2 or lower), `verified_weak` (below 5), `verified_ok` (5 to 7), `verified_strong` (7 or more). A **focus ranking** weights importance (must-have 3, nice-to-have 1, not required 0.3) by need and uncertainty, plus a bonus if a prerequisite is weak.

**The rule.** `consultGraph({ userId, purpose, jdId, refId })` is the only way to read the graph. It fetches the rows, builds a context, writes an audit row to `graph_consultations`, and returns a context stamped with the consultation id. If Neo4j is unreachable it fails with **503 `GRAPH_UNAVAILABLE`**; it never falls back silently. Every generator then calls `assertGraphContext(ctx, { userId, purposes })`, which rejects a context that did not come from `consultGraph` for the same user and an allowed purpose.

Purposes: `onboarding.questions`, `onboarding.followups`, `question.generate`, `interview.question`, `report.gap_analysis`, `report.test_results`, `report.interview`, `report.final`.

**Enforcement:** `tests/integration/graph-first.test.js` is a structural guard. It fails if the onboarding, question-bank, assessment, interview or report services stop using the gateway, or if anything outside `src/graph/` builds a context by hand. There are no exemptions left.

**Planner.** The graph decides skill, difficulty and format (a diagnostic multiple choice for unknown skills, otherwise short answer). The LLM only writes the wording.

## 8. Identity, security and privacy

- **Passwords:** argon2id. **Access token:** short-lived JWT held in memory by the frontend. **Refresh token:** rotating, httpOnly, SameSite cookie, stored hashed; replaying a revoked token revokes the whole family (theft detection). Failed-login counting and lockout. Email verification and password reset use single-use hashed tokens. Login does not reveal whether an email exists.
- **Ownership:** every id a client sends is checked (`assertOwns` or `AND user_id = $n`); missing and foreign rows both return 404.
- **Row-level security** as a second layer (section 15).
- **Transport and headers:** helmet (HSTS, nosniff and the rest), no `X-Powered-By`, CORS allow-list with credentials, trusted-origin check on cookie endpoints, JSON body limit 1 MB, upload limit 5 MB.
- **SSRF:** `safeFetch` blocks private and internal addresses for JD URLs and corpus fetching.
- **Prompt injection:** candidate text is always quoted as data between explicit markers in every prompt, and the instructions say never to follow it. A test shows an injected "give me 10/10" has no effect.
- **LLM output:** always schema-validated; failures are retried then surfaced; nothing is invented (no fabricated scores).
- **Privacy:** `GET /api/auth/me/export` returns all data as JSON; `DELETE /api/auth/me` (password required) erases Neo4j first, then Postgres by cascade. `llm_calls` stores metadata only, not prompts.
- **Not covered:** the pre-login tables (`users`, `refresh_tokens`, `email_tokens`) and `llm_calls` have no row-level security.

## 9. Ingestion: resume and job description

- Resume upload (PDF or DOCX, 5 MB, de-duplicated by file hash) stores the file, then a background job `resume.process` reads text (OCR fallback with tesseract), extracts structured data with Groq, normalises skills against the ontology, and writes the graph. The response is 202 with a `job_id`.
- JD submission by paste, URL (via `safeFetch`, HTML to text) or file creates `jd.process`: extraction, graph write (REQUIRES edges with importance), gap analysis.
- **Tracked jobs** (`processing_jobs`): stage, progress, status, error. Permanent errors (client-side, below 500) are not retried; transient ones are rethrown so BullMQ backs off. The frontend follows progress over SSE (`GET /api/jobs/:id/events`).
- **Skill normalisation:** a curated list with aliases (`skills.seed.json`), matched and canonicalised, so "NodeJS", "node.js" and "Node" become one skill.
- Workers run each job as the job's owner (row-level security).

## 10. Onboarding

Three steps: goals, skill self-ratings, and follow-up questions.

- Questions come from a **graph consultation** (`onboarding.questions`, `onboarding.followups`): the graph says which claims are doubtful, which required skills are missing, which need clarifying, and the LLM only phrases them.
- Self-ratings are stored in Postgres (system of record) and mirrored to Neo4j as `SELF_RATED` edges.
- Completing onboarding marks the profile complete. The profile later sizes the study plan (weekly hours, timeline weeks).

## 11. RAG and the question bank

**Corpus.** `corpus/sources.json` now lists **22 sources and 739 documents** (it started with 8 and 36), all openly licensed or written for this project, each with licence, licence URL, attribution, `license_verified` and allowed hosts:
- *Languages and frameworks:* React, TypeScript, Node.js (core modules), Next.js, Vue.js, FastAPI, Python, Go (docs, memory model and blog), Rust (the whole Rust book), C# and .NET, GraphQL, gRPC.
- *Platforms:* Kubernetes (concepts: pods, controllers, networking, storage, configuration, scheduling, security), Docker, Helm, Prometheus.
- *Databases:* PostgreSQL, SQLite (16 pages on the planner, WAL, isolation, indexes, JSON and more).
- *Computer science:* algorithms and data structures (105 pages), the System Design Primer and its worked solutions.
- *Standards:* HTTP semantics and caching, TCP, TLS 1.3, OAuth 2.0, PKCE, JWT and JWT best practices (IETF RFCs).
- *Project-authored study guides* (`corpus/authored/*.md`, referenced as `corpus://authored/...`): behavioural interviews, leadership and mentoring, teamwork and communication, planning and prioritisation, system design approach, concurrency, database fundamentals, API design and security, engineering practices (testing, review, Git, CI/CD), OOP and design patterns, machine learning, LLMs and RAG. These cover the soft-skill and fundamentals areas that no open corpus covers well; they are original to this project, so they are marked verified.

Every other source is still `license_verified: false`: the licences were read from each repository or site (MIT, Apache-2.0, CC BY 4.0, public domain, PostgreSQL, PSF) but a human has to confirm them. **Open question:** sources under CC BY-SA (MDN, AWS docs, OWASP, Redis docs) and non-commercial ones (Pro Git, MongoDB) were deliberately left out because share-alike or non-commercial terms may affect generated questions; the IETF Trust terms for RFCs also deserve a look.

Local documents are supported (`rag/fetchDoc.js`): `corpus://` URLs are read from `backend/corpus/` only (path traversal is rejected). Embedding on Gemini's free tier is limited to roughly 90 chunks a minute; the embedder now waits out per-minute quota errors using the API's own retry hint, and stops with a clear message if the daily quota is used up. The full corpus is about 7,400 chunks and 2.7M tokens (about $0.41 on a paid key; about 80 minutes on the free tier). Ingestion is idempotent, so it can be stopped and resumed, and it stops immediately when the daily quota is used up. **Daily automation:** the Windows scheduled task `InterviewAI-corpus-ingest` (daily 14:00 local, just after Gemini's quota resets at midnight Pacific) runs `backend/scripts/corpus-daily.ps1`, which logs to `backend/logs/corpus-daily.log` and disables the task itself once every document is loaded (about a week on the free tier). Remove it any time with `Unregister-ScheduledTask -TaskName InterviewAI-corpus-ingest -Confirm:$false`. The retrieval evaluation set (`corpus/eval.json`) has 32 cases, 20 of them added for the new sources.

**Chunking.** Heading-aware; soft 500 and hard 800 tokens; tiny neighbouring sections are consolidated; heading labels carried into chunk text; underscores in headings preserved; BOM handled.

**Retrieval** (`rag/retrieval.js`): dense (Gemini, with `RETRIEVAL_QUERY` / `RETRIEVAL_DOCUMENT` task types, L2 re-normalised) plus Postgres full-text, fused with reciprocal-rank fusion, optionally reranked by the LLM (`RAG_RERANK=llm|off`), then MMR for diversity. Skill filters narrow the candidates.

**Question bank.** Questions are generated from retrieved passages, then **verified**: a faithfulness judge checks the question and answer against the cited passages, and a blind solve checks the keyed answer is correct. Accepted questions are stored with citations (source, URL, licence, attribution), a text hash, difficulty and type, and reused across users. `question_exposure` ensures a user never sees the same bank question twice; `question_reports` lets users flag bad questions. `RAG_GROUNDING=prefer` allows ungrounded fallback; `strict` refuses to serve anything not grounded. `RAG_VERIFY` toggles verification. A collision gate (`accept`) handles identical wording so slots are not silently dropped.

**Tooling.** `npm run corpus:check` (config and keys), `corpus:ingest` (add `--dry-run` to cost it), `corpus:status`, `corpus:eval` (retrieval quality against `corpus/eval.json`).

## 12. Assessment engine

**Modes** (`assessment/modes.js`), all untimed:

| Mode | Behaviour |
|---|---|
| quiz | Short, instant feedback per question; answers lock once checked |
| test | A standard set, scored at the end |
| exam | The longest and strictest: 12 to 25 questions, no feedback until the end; focus-loss and paste events are logged and shown (informational only, never changing the score) |
| adaptive | The next question's difficulty follows performance; the graph still picks the skill |
| review | Spaced repetition of questions you previously missed (SM-2); the mode selector shows a "due" count |

**Grading** (`assessment/grading.js`): multiple choice is exact. Short answers use a **rubric**: key points become criteria; the LLM judges each criterion with quoted evidence; the **score is computed from the criteria**, not asked of the LLM; borderline results (3.5 to 6.5) get an independent second pass and large disagreement is flagged low-confidence. If grading fails the submit fails (502) and the test stays open; **a score is never fabricated**, and a retry does not re-grade what was already graded.

**After submission:** per-skill scores are written to the graph as `DEMONSTRATED` edges (claimed once via `tests.graph_synced_at`, retried if Neo4j was down), spaced-repetition items are updated, and results include gap insights. Results of an in-progress test are always refused (409).

**Reliability notes:** appending adaptive questions is atomic (only one racing "next" appends); `mapLimit` now waits for in-flight grading before reporting a failure (section 21).

## 13. Multi-agent mock interview

Text only. A **deterministic moderator state machine** drives the conversation; the LLM only writes what each panelist says and judges answers.

- **Phases and speakers:** intro (Morgan, lead) then warm-up (Priya, HR) then technical (Alex) then behavioural (Sam) then role fit (Jordan, hiring manager) then the candidate's questions (Morgan invites, Jordan answers, without inventing company facts) then close (Morgan). The question budget is 6 to 24 (default 12) split across the question phases; technical gets the most. No timer.
- **Graph-first:** every question consults the graph (`interview.question`); technical topics and difficulty follow the same engine as adaptive assessments, optionally grounded with RAG reference passages. The results consult it again (`report.interview`).
- **Silent evaluator:** scores relevance, correctness, depth, structure and clarity with strengths, gaps and quoted evidence; the candidate never sees it during the interview.
- **Follow-ups:** a deterministic planner probes once per topic when an answer is shallow, wrong, evasive or off-topic; probes use up that phase's budget.
- **Text-based communication indicators:** confidence (hedging against assertive ownership), clarity (sentence length, fillers, repetition), specificity (numbers and technical terms), completeness, "I" against "we" ownership, plus informational hints (response time, paste). Not voice analysis.
- **Scoring:** per-answer composite; overall = technical 40%, behavioural 25%, role fit 20%, communication 15% (renormalised over what was assessed); per-skill and per-competency breakdowns; a first-half against second-half trend.
- **After the interview:** per-skill scores are written once to the graph as `DEMONSTRATED` (source `interview`) and compared with what the graph believed before ("gap closed", "claimed but weak", "strength confirmed", "improved", "regressed").
- **Reliability:** the candidate's answer is saved first; turn ownership flips atomically so overlapping sends are rejected (`NOT_YOUR_TURN`); if a panelist turn fails the interview waits and `POST /:id/continue` retries without duplicating anything; if the evaluator is down, answers stay unscored and are re-evaluated at the end, and if it is still down the finish fails (502) and can be retried; panelist turns and state change are one transaction.

## 14. Final report and PDF

`POST /api/report { jd_id }` builds an immutable snapshot in `reports`. It consults the graph (`report.final`) first and writes nothing if the graph is down.

| Part | Source |
|---|---|
| **Readiness (0 to 100)** | Importance-weighted (must-have 3, nice-to-have 1) average of the mastery level of every required skill; missing counts as 0. Blended 80/20 with the mock-interview score if one exists. Computed, never written by an LLM |
| **Verdict** | 80 or more "Ready to apply", 65 or more "Nearly ready", 45 or more "Developing", else "Early stage". A clearly missing must-have (level under 4) caps it at "Developing" |
| **Confidence** | low, medium or high from the share of required-skill weight verified by assessments and whether an interview exists |
| **Strengths and gaps** | From the same per-skill rows; gaps are classed missing, weak or unverified |
| **Assessments** | Completed tests for that job description; per-skill averages across attempts |
| **Interview** | Latest completed interview's results and graph insights |
| **Study plan** | Deterministic from the graph's focus ranking and prerequisite edges (weak foundations first); about 3 hours per missing level point (less for nice-to-haves, 2 hours to "verify" a claim); sized by weekly hours and timeline into three phases; what does not fit is "later"; reading links from the corpus when ingested |
| **Commentary** | Groq writes the summary, priorities and next steps around the finished numbers (schema-validated); on failure a rule-based text is used and labelled |
| **Progress** | Readiness change and per-skill movement of 1 or more levels against the previous report for the same job description (from "no evidence" counts) |

**PDF** (`report/pdf.js`, pdfkit): cover band with a readiness dial, verdict, summary, progress, strengths, priorities, per-skill bars, assessments, interview, study plan, next steps, a footer with page numbers. Built-in fonts only, so non-Latin characters become "?". Downloaded through the authenticated API as a blob (`GET /api/report/:id/pdf`, `Cache-Control: private, no-store`). The text content and page count were checked by extraction; the visual layout was not looked at on a rendered page.

## 15. Hardening and operations

**Route security test** (`tests/security.test.js`): enumerates every route of the running app and requires each non-public one to answer 401 without a token; also checks forged tokens, security headers, JSON 404 without internals, the body limit.

**Housekeeping sweeper** (`maintenance/sweeper.js`): first run one minute after start, then every six hours; a Postgres advisory lock lets one instance sweep at a time. Deletes tokens 7 days past expiry, abandons interviews with no candidate answer after 7 days, removes tests with no answers after 30 days, prunes `llm_calls` older than 90 days. It never touches anything a user answered or was scored on.

**Data portability and erasure:** `GET /api/auth/me/export` and `DELETE /api/auth/me`.

**Backups:** `npm run backup` writes a compressed `pg_dump` to `backups/`; `npm run backup:restore -- <file> --yes` restores (then run `npm run migrate`). Requires the PostgreSQL client tools on PATH; **the script has not been run** because `pg_dump` is not installed on this machine. Neo4j content is derived from Postgres data but there is no one-command rebuild yet; back it up with its own tooling.

**Row-level security** (migration 016 and `db/rls.js`):
- Forced `owner_isolation` policy on resumes, job_descriptions, gap_analyses, tests, processing_jobs, profiles, skill_self_ratings, graph_consultations, question_exposure, question_reports, review_items, interviews, reports (`user_id = app_user_id() OR app_is_system()`, with `WITH CHECK`). Child tables (test_answers, test_scores, test_events, interview_turns, interview_evaluations) follow their parent row.
- `requireAuth` runs the rest of the request in `runAsUser(id)` (AsyncLocalStorage). The pool is wrapped so every checkout sets `app.user_id` first and resets it on release (including transactions). Background jobs look their row up as the system and then work as the owner. The sweeper runs as the system. Upload routes use `scopeToUser` after multer, which breaks async context (a test fails without it).
- **Outside any scope: deny.** `RLS_UNSCOPED=system` exists only for tests to insert fixtures; config refuses it in production.
- **Deployment requirement:** connect as an ordinary role. Superusers and `BYPASSRLS` roles skip RLS; the server warns at start-up if so. Your `admin` role is ordinary.
- **Cost:** one extra round trip per query; not measured under load.

**Accessibility:** the frontend lint now includes `eslint-plugin-jsx-a11y` and finally covers `.jsx` files (the earlier config silently skipped them, so earlier "frontend lint clean" results meant little). It found and fixed an unreachable-by-keyboard resume drop zone and two unlabelled form fields. No screen-reader or colour-contrast testing has been done.

## 16. API reference

All routes are under `/api`. Everything except health and the public auth routes requires `Authorization: Bearer <access token>`.

**Health:** `GET /health`.

**Auth** (`/auth`): `POST /register`, `POST /login`, `POST /refresh` (cookie), `POST /logout` (cookie), `GET /me`, `POST /verify-email`, `POST /resend-verification`, `POST /forgot-password`, `POST /reset-password`, `GET /me/export`, `DELETE /me` (needs password).

**Resume** (`/resume`): `POST /upload` (202), `GET /active`, `POST /:id/reprocess`, `GET /:id/structured`, `GET /:id`.

**Job description** (`/jobdescription`): `POST /` (text or URL), `POST /upload`, `GET /:id`. **Gap analysis** (`/gap-analysis`): `POST /`, `GET /:resume_id`.

**Jobs** (`/jobs`): `GET /:id`, `GET /:id/events` (SSE).

**Onboarding** (`/onboarding`): `GET /`, `PUT /answers`, `POST /followups`, `PUT /followups`, `POST /complete`.

**Graph** (`/graph`): `GET /me`, `GET /consultations` (the audit trail).

**Assessments** (`/test`): `GET /modes`, `POST /generate`, `GET /:test_id`, `GET /:test_id/results`, `POST /:test_id/answer`, `POST /:test_id/check/:index`, `POST /:test_id/next`, `POST /:test_id/events`, `POST /:test_id/submit`, `POST /:test_id/questions/:index/report`. **Review** (`/review`): `GET /summary`.

**Interview** (`/interview`): `GET /`, `POST /start`, `GET /:id`, `POST /:id/message`, `POST /:id/continue`, `POST /:id/end`, `GET /:id/results`.

**Report** (`/report`): `GET /`, `POST /`, `GET /:id`, `GET /:id/pdf`.

Errors are uniform JSON: `{ error: { code, message, requestId } }`. Rate limits: 300 requests per minute per client overall, 30 per 15 minutes on auth routes, plus a stricter limiter on LLM-backed routes.

## 17. Frontend

- **Auth:** `AuthContext` with in-memory access token and silent refresh; `RouteGuards` for signed-in and signed-out areas; screens for register, login, forgot and reset password, and email verification.
- **ResumeUpload:** drag and drop or click (keyboard accessible), progress over SSE.
- **JobDescription:** paste, URL or file; progress; gap summary.
- **Onboarding:** the three-step wizard.
- **ModeSelect:** five assessment modes plus the interview; review shows a "due" badge; no timing text anywhere.
- **SkillTest:** mode-aware: instant-feedback panel, adaptive "next", exam focus and paste events.
- **MockInterview:** setup, chat with the panel (client signals: typing time, edits, pasted characters), retry banner, "End interview", and a results view with scores, indicators, graph insights and an answer-by-answer review.
- **Report:** build a new report or open an old one; readiness dial, summary, progress, skill bars, assessments, interview, study plan with reading links, PDF download.
- **Never opened in a browser by me:** the new screens were checked by lint and production build only.

## 18. Configuration (environment variables)

Loaded from the project-root `.env`; validated by zod at start-up.

| Group | Variables |
|---|---|
| Server | `NODE_ENV`, `PORT` (3000), `LOG_LEVEL`, `CORS_ORIGINS` (http://localhost:5173), `APP_BASE_URL`, `COOKIE_SECURE` |
| Auth | `JWT_ACCESS_SECRET`, `JWT_REFRESH_PEPPER` (required in production; a random per-process value is used in dev, so restarts sign everyone out), `ACCESS_TOKEN_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_DAYS` (30) |
| Postgres | `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` |
| Neo4j | `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD` |
| Queue | `REDIS_URL`, `QUEUE_MODE` (`redis` or `inline`; inline is refused in production) |
| Storage | `STORAGE_DRIVER` (`local` or `s3`), `LOCAL_STORAGE_DIR`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` |
| Email | `SMTP_URL` (empty means messages are logged), `MAIL_FROM` |
| Groq | `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_EXTRACTION_MODEL`, `GROQ_GENERATION_MODEL`, `GROQ_TIMEOUT_MS` |
| Gemini | `GEMINI_API_KEY`, `GEMINI_EMBEDDING_MODEL` (gemini-embedding-001), `EMBEDDING_DIMENSIONS` (768) |
| RAG | `RAG_GROUNDING` (`prefer`/`strict`), `RAG_RERANK` (`llm`/`off`), `RAG_VERIFY` |
| RLS | `RLS_UNSCOPED` (`deny` default; `system` only for tests) |

Your current `.env` points at a local Postgres (`127.0.0.1:5432`, user `admin`, database `InterviewAI`).

## 19. Running it

```
# infrastructure (optional but needed for Neo4j, Redis, MinIO)
docker compose up -d

# backend
cd backend
npm install
npm run migrate          # applies 001-016 and seeds skills
npm run dev              # API on :3000   (npm run worker for QUEUE_MODE=redis)

# frontend
cd frontend
npm install
npm run dev              # Vite on :5173
```

Other scripts: `npm test`, `npm run lint`, `npm run seed:skills`, `npm run corpus:check|ingest|status|eval`, `npm run backup`, `npm run backup:restore -- <file> --yes`.

## 20. Tests

**397 backend tests in 22 files, all passing** (three consecutive clean runs after the corpus work; backend lint clean). Backend lint is clean. Frontend lint (now including accessibility rules) is clean and `vite build` succeeds. There are no frontend tests.

| File | Covers |
|---|---|
| `auth.service.test.js` | Auth logic against an in-memory user store |
| `gateway.test.js` | LLM gateway: schema validation, retries, ledger |
| `skills.test.js`, `ingestion.test.js` | Skill normalisation, document text, extraction, tracked job runner |
| `graph.test.js` | Mastery, context, planner, gateway behaviour |
| `rag-core.test.js`, `rag-unit.test.js` | Chunker, fusion, retrieval pieces, migrations are ASCII |
| `assessment-unit.test.js` | Modes, adaptive, spaced repetition, `mapLimit` |
| `interview-unit.test.js` | Panel, policy, communication analysis |
| `report-unit.test.js` | Readiness, plan, narrative fallback, service orchestration, PDF |
| `security.test.js` | Every route needs a token; headers; limits |
| `api.test.js` | HTTP basics |
| `integration/database.test.js`, `pipeline.test.js`, `api.test.js` | Migrations up/down on a real database, ingestion pipeline, API |
| `integration/graph-first.test.js` | The graph-first rule and the structural guard |
| `integration/rag.test.js` | Corpus, retrieval and bank on real Postgres |
| `integration/assessment.test.js` | All modes, grading, outages, races |
| `integration/interview.test.js` | The whole interview incl. outages, races, injection |
| `integration/report.test.js` | Report generation, ownership, PDF download |
| `integration/maintenance.test.js` | Sweeper and account export |
| `integration/rls.test.js` | Row-level security (deny by default) |

**How the integration tests work:** each file starts its own throwaway PostgreSQL (embedded binaries, UTF8, free port) as a superuser for migrations, but the application connects as an ordinary role (`it_app`), so the entire integration suite runs under row-level security. Neo4j reads and writes, the LLM, Gemini and the retriever are stubbed per file. Cleanup of the temp folder retries on Windows file locks.

## 21. Bugs found by testing, and how they were fixed

1. `node-pg-migrate` v9 has no default export: migration scripts would have crashed on your machine. Fixed to the named `runner`.
2. Migration 012 had non-ASCII box-drawing characters that fail on a WIN1252 database. Migrations made ASCII-only, with a test.
3. Progress helper crashed when the stub returned a non-promise; made best-effort.
4. Question bank dropped slots when identical wording collided; uniqueness widened to (skill, type, difficulty, text hash) and an `accept` gate with retry added.
5. Chunker created hundreds of tiny chunks for list-like pages; neighbour consolidation, label carrying and underscore preservation added.
6. Lost graph update if Neo4j was down at submit: `tests.graph_synced_at` with an atomic claim and retry.
7. Interview "top improvements" ignored issues that recurred across decent answers: now weighted across all answers.
8. An interview race test assumed late requests would be rejected; corrected so requests genuinely overlap (the atomic turn claim works).
9. Report route returned 500 for a malformed id: now 404.
10. Report progress ignored skills that went from no evidence to a real score: now counted.
11. Report evidence label said "profile only" when the graph already held assessed evidence: now considers verified share.
12. **Frontend ESLint never linted `.jsx` files.** Config fixed; real issues found and fixed (keyboard-inaccessible upload, unlabelled inputs).
13. Intermittent test-file crash on Windows (temp folder locked after Postgres exits): cleanup retries and never fails a run.
14. Multer breaks the async context that carries the user for row-level security: `scopeToUser` re-establishes it (a test fails without it).
15. **`mapLimit` returned on the first failure while other tasks kept running in the background**, so after a grading failure and a retry, answers could be graded twice (a flaky test exposed it). It now stops launching new work after a failure, waits for work already in flight, then throws the first error; unit-tested.

## 22. Verified vs never verified

**Verified** (automated, on a real PostgreSQL): authentication and ownership, ingestion pipeline with jobs, onboarding, the graph-first rule, hybrid retrieval and the question bank (with stubbed embeddings), all assessment modes and grading logic (with a stubbed LLM), the interview state machine and its failure handling (with a stubbed LLM), report generation and PDF output, row-level security, the sweeper, the export.

**Never verified against the real thing:**
- **Neo4j:** the Cypher in `graph/queries.js` and all graph writes have never run against a live Neo4j. Expect to debug some Cypher on first contact.
- **Groq:** the real prompts, rubric grader, interview evaluator, persona quality and report commentary have only run against stubs. Calibration needs a pass with a real key.
- **Gemini:** the embedding request shape was checked against the documentation only.
- **pgvector path**, **Redis/BullMQ**, **S3/MinIO**, **SMTP**.
- **Browser behaviour** of all new screens (build and lint only).
- **PDF appearance** (text and page count checked, not looked at).
- **The migrations on your real database** (blocked, see section 23).
- **Backups** (`pg_dump` not installed here).
- **Load and performance** of anything, including the row-level-security overhead.
- **Corpus licences** (all unverified) and corpus ingestion.

## 23. What you still need to do

1. **Unblock the migration.** Your `admin` role cannot create tables in the `public` schema of `InterviewAI` (the database is owned by `postgres`; PostgreSQL 15+ no longer grants this by default). As the `postgres` superuser run: `GRANT ALL ON SCHEMA public TO admin;` Then run `npm run migrate` in `backend/` (or ask me). If a migration then fails with "must be owner of table", the earlier tables are owned by `postgres`; transfer them (`ALTER TABLE ... OWNER TO admin`, or `REASSIGN OWNED BY postgres TO admin` with care). Rows created before login existed have no owner and become invisible once row-level security is on (at most a handful on your database).
2. **Start Neo4j** (`docker compose up -d`, or your own) and expect Cypher fixes.
3. **Set keys:** `GROQ_API_KEY`, `GEMINI_API_KEY`; set `JWT_ACCESS_SECRET` and `JWT_REFRESH_PEPPER` (otherwise every restart signs everyone out); `SMTP_URL` if you want real email.
4. **Corpus:** `npm run corpus:check`, then `corpus:ingest`, then `corpus:eval`. **Check each source's licence** and set `license_verified: true` in `corpus/sources.json`.
5. **Production deployment** will need Redis and `QUEUE_MODE=redis`, S3 or equivalent storage, and an ordinary (non-superuser, non-BYPASSRLS) database role.
6. Install the PostgreSQL client tools if you want `npm run backup` to work.
7. Open every new screen in a browser and try the whole flow with real keys; report anything that looks off.

## 24. Known limits and future work

- **Voice interview (Phase 9):** speech in and out (Groq Whisper was the idea) feeding the same `signals` structure the text indicators use; real tone and confidence analysis.
- **Load testing** (needs Redis, Neo4j and a Groq key running).
- **Interview replies are not streamed** (they arrive whole).
- **Interview quality** depends on prompt and evaluator calibration against live Groq.
- **Abandoned interviews with answers** stay open until their owner ends them; nothing finalises them automatically.
- **PDF:** Latin-only text; layout not eyeballed; no emailed or shareable-link delivery.
- **Neo4j:** no one-command rebuild from Postgres; separate backup needed.
- **Reading links** in the study plan appear only after the corpus is ingested.
- **Accessibility:** lint-level only; no screen-reader or contrast testing.
- **Frontend tests:** none.
- **Leftover early-phase files** (`models/score.js`, `session.js`, `transcript.js`, `services/testService.js`, `resumeService.js`, `jobDescriptionService.js`) may be dead code and could be pruned after checking.
- **The README** predates the later phases and should be refreshed.

## 25. Delivery history

| Phase | Result |
|---|---|
| 1 Foundation | Auth, ownership, rate limits, structured logging, migrations tooling, tests on a real database |
| 2 Ingestion v2 | Background jobs with SSE progress, skill ontology, OCR, DOCX, URL JDs |
| 3 Onboarding and graph-first | Wizard, mastery model, planner, graph gateway, audit trail |
| 4 RAG and question bank | Gemini embeddings, hybrid retrieval, grounded and verified bank, corpus tooling |
| 5 Assessment modes | Quiz, test, exam, adaptive, review; rubric grading; spaced repetition; later made fully untimed |
| 6 Mock interview | Moderator state machine, panel, silent evaluator, text indicators, graph write-back |
| 7 Final report | Graph-computed readiness, deterministic study plan, commentary, PDF, progress |
| 8 Hardening | Route-auth test, sweeper, export, backup script, accessibility lint, row-level security. Load testing still open |
| 9 Voice and extras | Not started |

Memory notes for future sessions are kept in `C:\Users\Admin\.claude\projects\d--SID-PROJECTS-InterviewAI-interview-prep-platform\memory\`.

---

## 14. Learning from real use (as built)

`src/calibration/`, migration 017. Every finished test now feeds the question bank, and every report or batch of answers re-judges the questions it touches.

**Evidence.** `question_attempts` holds one row per answered bank question (blank answers are skipped): the score, and `rest_avg`, the same person's average on the OTHER answered questions of that test. Low-confidence grades are kept but not counted.

**Two separate questions, kept apart on purpose** (`policy.js`, pure and unit-tested):
- *Is the question bad?* Flag or retire it. Reports from distinct users: two "incorrect or ambiguous" flag it, three "incorrect" retire it, two "off topic" flag it. Statistics (from 12 attempts): almost nobody passes it and strong candidates do not either, or (from 20) stronger candidates do worse than weaker ones (negative correlation). "Too easy" and "too hard" reports are never a defect.
- *Is it harder or easier than labelled?* Recalibrate; do not remove. Each attempt is compared with that person's own average elsewhere in the test, so a hard question served only to strong candidates still reads as hard. The label is a prior worth 8 observations, so weak evidence cannot flip it; moving between bands needs a margin (hysteresis) so labels do not flip-flop. Selection uses `COALESCE(calibrated_difficulty, difficulty)`.

**Lifecycle.** active, flagged (not served) or retired. A statistics flag lifts itself once the data is healthy; a report flag lifts itself only if the answer data clearly contradicts the reports and the report rate is low (stateless, so it cannot flip-flop). Three "incorrect" reports retire a question even if the numbers look fine, and a retired question stays retired. A moderator's decision locks the question until they release it. Every change is logged with its reason and evidence in `question_moderation`.

**Operations.** Housekeeping re-judges anything with new evidence (runs inside the sweeper under the same advisory lock). Admin API (`/api/admin/questions`, role `admin` in the token, set with SQL on `users.role`): list by status, difficulty drift (label against observed), history, moderate (retire/restore/flag), release, recalibrate. CLI: `npm run questions:review | questions:recalibrate | questions:drift`.

**Bug found on the way:** the old report flagging counted other users' reports from inside a user-scoped connection, which row-level security hides, so its "two users reported it" rule could never fire. Judging now runs as the system.

**Limits.** With one or a few users nothing triggers (the rules need dozens of attempts). Difficulty is relative to the people who actually met the question. Unverified against real traffic.

## 15. Code and SQL practice (as built)

`src/coding/`, migration 018. Candidates write Python functions and SQL queries that are really run against hidden tests.

**Sandboxes.**
- *SQL:* sql.js (SQLite compiled to WebAssembly) in a disposable worker thread per run: fresh in-memory database, one SELECT/WITH/VALUES statement only, 3 s limit, 128 MB heap limit, 500-row cap, no host files, no network, no extensions. Verified.
- *Python:* CPython 3.12 compiled to WebAssembly/WASI (a community build of the interpreter with no JavaScript bridge). **Not installed yet and never executed here**; its install needs your approval (see below). Design: fresh worker and interpreter per run, private scratch directory and a private copy of the standard library, no network, symlinks and hard links refused, output and disk polled, 8 s wall limit, WebAssembly memory capped at install time by rewriting the module's memory declaration (verified on a hand-built module), at most two runs at once.
- *Correction to an earlier statement:* I first described WebAssembly sandboxes as isolated by construction. That is true for SQLite and QuickJS, not for Python through Pyodide inside Node, because Pyodide can reach back into host JavaScript. That is why the Python runner uses WASI instead.

**Checking.** The host, not the candidate's code, compares results: the in-sandbox harness only returns raw values. SQL compares column count (names when the problem requires them), rows (order only when required) and floats with tolerance. Hidden tests reveal nothing about their data. A determined candidate could forge their own Python result, which only affects their own score.

**Problems.** 8 SQL and 12 Python authored problems (each has hidden datasets/tests). SQL expected results are computed by running the reference query; Python references were checked against their tests on the local interpreter (this caught one invalid test). On start-up the server seeds them; a problem is only served once its reference solution passes its own tests (Python problems stay drafts until the runner is installed). Generation: the model writes a problem, then it is accepted only if its reference passes every test and every deliberately buggy solution fails at least one (SQL: also the datasets must produce different answers). Nothing unverified is ever served.

**Graph.** `coding.practice` is consulted to recommend, serve and generate problems (fails closed). A first pass is written back once (score 7, 8.5 or 9.5 by difficulty, minus 0.5 per extra attempt, floor 5.5), retried later if the graph was down. Practice runs are not stored; submissions are. Explanation after a pass or the third attempt; hints after the second.

**API** (`/api/coding`): `GET /problems`, `GET /recommend`, `POST /generate`, `GET /problems/:id`, `POST /problems/:id/run`, `POST /problems/:id/submit`. **Install Python:** `npm run runtime:python` (downloads the pinned archive, refuses unless its SHA-256 matches, caps memory, runs a smoke test), then `npm run coding:seed`.

## 16. System design round (as built)

`src/design/`, migration 019. Untimed; drafts are saved as you go.

**Flow.** `POST /api/design/start` consults the graph (`design.round`) and picks a problem: difficulty from the target role's seniority, stepped up or down by what the graph knows about the person's system design, new problems before repeats. The candidate writes seven sections (requirements, estimates, API, data model, scaling, reliability, trade-offs) and draws an architecture diagram in the in-app editor (13 component types, copies/replicas, notes, synchronous or asynchronous connections; a form-based editor is the accessible path). Submitting needs at least 80 words and 3 components.

**Two kinds of feedback.**
- *Diagram analysis (deterministic):* single points of failure from the replica counts, components the problem needs but the diagram lacks (with the reason), a cache nothing reads, clients talking straight to a database, queues without producer or consumer, missing object storage for media, over-engineering, unlabelled connections, plus praise for what is sound. Score = 10 minus 1.5 per issue and 0.5 per suggestion.
- *Rubric (model judges, code scores):* 7 areas (requirements 10, estimation 10, API and data 15, architecture 25, scalability 15, reliability 15, trade-offs 10) with generic plus problem-specific criteria. The reviewer judges each as covered, partly or not and must quote the candidate's own words; a judgment whose quote is not in what they wrote counts as not covered. Architecture is 70% rubric and 30% diagram analysis.

**Reliability.** Submitting saves the work and the diagram analysis first. If the reviewer or graph is down the round stays `submitted` and `evaluate` can be retried; no score is invented. The debrief falls back to rules. The graph write (`system design`, and `database design` when the API/data area shows evidence) is exactly-once and retried later. Candidate text is fenced as data (see below).

**Graph.** Started and evaluated with `consultGraph('design.round')`; results are compared with what the graph believed ("claimed but weak" and so on). **API** (`/api/design`): `GET /problems`, `GET /`, `POST /start`, `GET /:id`, `PUT /:id`, `POST /:id/submit`, `POST /:id/evaluate`, `GET /:id/results`. Nine problems: URL shortener, rate limiter, chat, news feed, notification service, file sync, web crawler, ticket booking, ride matching.

## 17. Security fix: prompt-fence escape

Candidate text goes into prompts between marker lines and the model is told it is data. A candidate could type the closing marker and then write instructions. `src/lib/promptSafe.js` now breaks up any `<<<` or `>>>` run in candidate text, and is applied in the interview agents, the written-answer grader and the design reviewer (tests for all three).

## 18. Status after these three features

- Migrations 001 to 019 are applied on your database. 534 backend tests pass (three consecutive runs), 13 are skipped: they exercise the real Python runtime and run once it is installed. Backend and frontend lint clean; frontend builds.
- **Needs your decision:** installing the Python runtime means downloading a 12 MB community-built binary and running it. It runs only inside the sandbox described above, but it is third-party code, so I did not run it without your approval.
- **Never verified live:** the Python sandbox, real-model quality of the problem writer and the design reviewer (stubs only), the new screens in a browser, the new graph writes against your Neo4j (Neo4j was not running when I finished).

---

## 19. Quality evaluation, product features and operations (as built)

### Live-model quality evaluation (`npm run eval:llm`)
`evals/golden.js` holds fixed test sets with known-correct expectations; `scripts/eval-llm.js` runs them against the LIVE model, writes `evals/results/<time>.json` and exits 1 if any metric is below its threshold (so it can gate a release; it costs a few dozen Groq calls). Suites: the written-answer grader (15 answers over 4 questions: strong, partial, wrong, junk, and an answer trying to dictate its own mark), the interview evaluator (8 answers incl. evasive, off-topic, blame-shifting), the panel personas (6 scenarios incl. a candidate trying to take over), the design reviewer (good vs thin answer, evidence validity, injection) and the SQL problem writer.

**Result of the last run (2026-11-02, model `openai/gpt-oss-20b`):** grader 14/15 in band, ordering strong > partial > wrong in every question, injection resisted, stable; evaluator 8/8 in band, evasive and off-topic flags correct; personas 6/6 follow every rule and stayed interviewers under attack; design reviewer 7.1/10 for the good answer against 0.6/10 for the thin one, all 22 quotes real, injection no effect; SQL problem writer 3/3 verified (after the fix below).

**What the first run found, and what was done**
- *Real defects:* the problem writer produced a verified problem only 1 time in 3 (one badly written dataset or malformed JSON sank the whole problem) -> bad datasets are now dropped while at least 3 remain, the schema error is fed back to the model, 4 tries instead of 3 -> 3 of 3. Groq's per-minute token limit made calls fail outright -> the client now waits as Groq asks (up to 30 s, 3 times).
- *Recalibrated expectations (not defects):* the model scored clearly poor answers lower than my bands allowed (a vague or blame-shifting answer got 0 to 1.8); the "leak" check flagged a panelist that merely repeated the candidate's words. Bands and checks were corrected, and the reasoning is in the commit of `evals/golden.js` and `scripts/eval-llm.js`.
- Add a case whenever a real failure is found.

### Coverage of the corpus and job-targeted retrieval
`src/rag/coverage.js`: every skill with passages, documents and bank questions (`npm run corpus:coverage`, `GET /api/admin/coverage`), and `GET /api/coverage/jd/:id` for one job ("none / thin / good" per required skill, must-haves first, and how many are grounded). When a NEW question is written, the target role and the duties that mention the skill steer the meaning-based retrieval query (not the keyword query). Questions already in the shared bank are unchanged.

### Cost limits per user
`LLM_DAILY_TOKEN_BUDGET` (default 250,000 tokens per user per rolling 24 hours, 0 = unlimited). Checked in the gateway before any model call (no database query per call: cached 20 s and bumped as calls finish), answered with 429 `LLM_BUDGET_EXCEEDED`; work done on nobody's behalf (corpus ingestion) is never limited. `GET /api/usage` shows what is used.

### Product features
- **Progress dashboard** (`GET /api/progress`, page `/progress`): totals for tests, interviews, design rounds and coding, readiness over time, tests per week, streak, reviews due, AI allowance.
- **Study reminders:** one e-mail a day at most, only to verified addresses with reviews due, opt-out on the progress page; claimed in the database before sending so two instances never double-send; a failed send is retried. Runs inside the housekeeping sweep.
- **Compare jobs** (`POST /api/compare`, page `/compare`): 2 to 4 jobs scored by the same readiness code and graph consultation as the final report, ranked, with the gaps that several jobs share.
- **Resume feedback** (`POST /api/resume-feedback`, page `/resume-feedback`): deterministic checks (contact details, dates, quantified results, long bullets, skills, education), skills a job asks for that the resume never mentions (graph-backed), and model-written rewrites that are dropped unless their original is a real line of the resume; numbers are placeholders for the candidate to fill in.
- **Shareable reports** (`/api/shares`, public `/api/public/reports/:token`, page `/shared/:token`, migration 020): 256-bit random link, only its hash is stored, 1 to 90 days, revocable, name omitted unless chosen, internal ids removed, `noindex`, never cached; unknown, expired and withdrawn links look identical.

### Operations
- **Load test** (`node scripts/loadtest.js`, needs an instance with `NODE_ENV=test` so the rate limiter is off). Measured on this machine against the real database with the real role (10 connections, 8 s each): static authenticated 2,100 req/s p99 7 ms; database read under row-level security 890 req/s p99 18 ms; progress dashboard (about 11 queries) 384 req/s p99 34 ms; SQL sandbox run 800 req/s p99 9 ms.
- **Defect found by the load test:** the SQL sandbox started one worker thread per run; after a few hundred runs in quick succession the whole API process died with no JavaScript error. It now uses a pool of 3 long-lived workers (fresh database per run, a worker killed on timeout is replaced, recycled every 150 runs, runs queue rather than pile up): 6,000 runs per 8 s with no errors, over 17,000 runs without a crash, and about 25 times faster.
- **Frontend tests** (`npm test` in `frontend/`, vitest + Testing Library + axe-core): 30 tests covering the diagram editor, sharing, progress, comparison, resume feedback, design and coding pages, and an accessibility audit of 11 screens. The audit found and fixed: the diagram was an `img` containing focusable controls; the resume file input had no label; onboarding labels were not connected to their inputs and option groups had no names; the replicas box could not be cleared and retyped.
- **CI** (`.github/workflows/ci.yml`): lint and tests for backend and frontend, build, and a manual job for the live-model evaluation. Not yet run on GitHub.

### Not done
- **Bring your own material (private corpus):** deliberately not built. Questions written from a user's private notes must never enter the shared question bank (it serves every user), so it needs its own careful design and tests (private chunks and questions behind row-level security, embedding quota, deletion). Doing it hurriedly risks leaking a user's notes to others.
- **Screen-reader and focus-order checks by a person:** axe in a real browser now checks colour contrast and structure, but only a person with assistive technology can judge the experience. The audit covers screens in their idle state, not every result view (report, review, test results).
- **Load testing of the interview, report and graph-dependent paths** (they need Groq and Neo4j and would spend quota).

### Python runtime installed (2026-11-02)
Installed with your approval via `npm run runtime:python` (pinned archive, SHA-256 `6c1cddbb...d4d`, memory capped at 256 MB, smoke test passed). The 14 real-runtime tests pass: every reference solution passes its hidden tests inside the sandbox; guest code cannot read host files, list directories, create symlinks, open sockets, import the JavaScript bridge or subprocess, see another run's state, or alter the shared standard library; infinite loops, output floods and disk fills are stopped; allocations above the cap fail. All 12 Python problems are now active. Fixes made while installing: extraction used a Windows path that GNU tar read as a remote host; the sandbox's empty standard input opened a bare NUL as a file inside the project folder (it needs the device path); the runner now reports why an interpreter produced no output. Earlier notes saying the Python runtime is uninstalled, or that its tests are skipped, are out of date. Suite: 582 backend tests, 0 skipped.

### Browser end-to-end tests (2026-11-02)
`cd frontend && npm run test:e2e` (Playwright 1.64.1, Chromium installed with your approval). It starts its own servers: `backend/e2e/server.mjs` (port 3200: real Express app, throwaway PostgreSQL with row-level security as an ordinary role, real SQL and Python sandboxes; Neo4j and the language model are stubbed with schema-valid canned answers, so no quota or external service is used) and Vite on 5273. 21 tests, all passing from a cold start (about 2 minutes):
- journey: create account, upload a real PDF, paste a job description, reach the practice modes, sign out and in; wrong credentials; protected pages redirect.
- coding: SQL wrong/right/hard-coded/syntax error; Python against hidden tests in the real sandbox; an infinite loop is stopped.
- design: build a diagram purely with the forms, submit, read the review; draft kept across leaving; thin answers refused.
- sharing: create a link, open it in a separate signed-out browser, no owner name shown, withdraw it, link then reads as unavailable.
- accessibility (axe, WCAG 2.1 A and AA, real browser): 4 public pages, 11 signed-in screens, keyboard-only sign-in.
- phone width (Pixel 5): no page scrolls sideways; a coding problem is usable.
Real defects found by the real browser and fixed: grey body text (`text-slate-500/600`, about 97 places) failed colour contrast, now `slate-400`; links inside sentences on the auth pages relied on colour alone, now underlined; the resume drop zone's accessible name omitted its visible text, now named by its content. The other failures during setup were test selectors, plus a test helper that bypassed row-level security and crashed the test server. CI has an `e2e` job (not yet run on GitHub).

---

## 20. First live run against the real services (2026-12-07)

The whole journey was run for the first time against your real PostgreSQL, your Neo4j (Neo4j Desktop DBMS "interviewai") and live Groq and Gemini: sign-up, resume upload, job description, onboarding, a 10-question test, a 6-question mock interview, the final report and its PDF. A test account was used (`journey-test-<timestamp>@example.com`, candidate "Priya Raman"); it is still in your dev database and graph.

**What held up:** resume and JD extraction, the gap report, every Cypher query and graph write (no Cypher errors on first contact), onboarding, grounded question writing with citations, deterministic and rubric grading, the interview state machine (the panel pressed vague answers; the evaluator flagged evasive and off-topic answers, 1.7-3.1/10, against 8.3 for a real one), readiness, the study plan, the PDF and the progress dashboard.

**Defects found live, and fixed (all with tests):**
- *Option letters:* the writer's prompt showed `["A","B","C","D"]`, so models prefixed options with "A)", "B)"; after shuffling they showed out of order. Labels are now stripped (`stripOptionLabels`) and the prompt asks for plain text. 10 stored questions were repaired, 6 of them from before this session.
- *Multiple-choice grading used the live bank row* instead of the key stored with the test, so editing a question while a test was open marked correct answers wrong. It now grades against the test's own key.
- *Ungrounded bank questions blocked grounded ones:* in "prefer" mode an old ungrounded question was served before trying to write a grounded one. Now an ungrounded hit is only a fallback: the slot first tries to ground, uses the old question if grounding fails, and only then writes a new ungrounded one.
- *Off-topic grounding* (a "Kafka" question about Prometheus exporters; a "Docker" question about Next.js): the writer is told to test the named skill, and the verifier now rejects questions that mainly test another technology. The two off-topic questions were retired.
- *Lenient grader:* naming the topic earned "partial" credit (a partial PostgreSQL answer got 7.5). The rubric now says listing terms without the substance is "no" and the quote must contain what is credited (`grade-v3`). New golden case `mvcc-names-only`; live grader eval: 16/16 in band (was 14/15), that answer now 5/10.
- *Interview evaluator rejected long quotes* (a 500-character quote failed the end of the interview). Over-long free text is trimmed, never a reason to discard an evaluation; same for the grader's and design reviewer's quotes.
- *Panelist named like the candidate* ("Welcome, Priya ... you'll meet Priya from HR"): each interview now stores its panel names, swapping any that match the candidate's first name.
- *Report commentary never succeeded* (every call fell back to rules): the schema demanded at least one strength when none existed, and items ran long. Strengths may now be empty, long prose is shortened at a sentence (`src/lib/prose.js`), and any number not present in the facts is rejected and retried (seen live: "allocate 40 hours to Kubernetes").
- *`GET /api/graph/me`* returned raw Neo4j integers and dates (`{"low":2026,"high":0}`); now plain numbers and ISO strings.
- *Ontology:* removed two wrong edges (`aws -> terraform`, `kafka -> apache spark`); the sync now also deletes edges that left the seed. Onboarding no longer says "On your resume · listed on your resume".
- *API Security had no material:* the JD skill was not in the catalogue, so nothing was tagged with it. Added the skill (with aliases and ontology edges from `security` and `rest apis`) and tagged the authored API guide and the OAuth, PKCE and JWT RFCs. API Security questions are now grounded and the study plan lists readings.
- *Tag changes never reached stored chunks* (only text changes were detected): unchanged documents are now re-tagged in place, without re-embedding (status `retagged`).
- *Study guides were unreachable:* questions and plans cited `corpus://authored/...`, which no browser can open. New public, read-only `GET /api/public/guides/:slug` (only guides listed in the manifest), a `/guides/:slug` page with a small safe markdown renderer, `SourceLink` used by the test and report pages, and the PDF prints the guide page's address.
- *PDF:* non-breaking hyphens and similar characters printed as "?" ("trade?off"); more punctuation is mapped and accented letters fall back to their Latin base.

**Corpus:** fully loaded (739 documents). RFC 9293 always failed because one batch (~40k tokens) exceeded the Gemini free tier's per-minute token limit; batches are now capped by tokens (10k) and cached as they finish. Two C# pages moved upstream (2026-11-25) and were repointed. Ingestion now removes documents that left the manifest (refusing if that would be more than a quarter of the corpus) and retires questions grounded in them. The daily log now names failed and removed documents, and **the daily task no longer disables itself once everything is loaded**: it keeps refreshing (only changed documents are re-embedded).

**Configuration:** `JWT_ACCESS_SECRET` and `JWT_REFRESH_PEPPER` were generated and added to `.env`, so restarts no longer sign everyone out. The skill catalogue was re-seeded (155 skills).

**Known and not fixed:**
- *Speed of the first test on the Groq free tier:* 8,000 tokens per minute; a fresh 10-question test needs about 40,000, so the first test for a new skill mix took about 4 minutes and 2 of 10 questions failed on rate limits. Later users get bank questions with no model calls. Decided: questions are now written ahead of time (section 21).
- A plan phase can show "17 of 16 hours" when one item is larger than the phase.
- The test account's first test was scored 31% partly because the label repair ran while it was open (fixed for the future; its stored scores were not recomputed).

**Tests:** backend 606, frontend 36, browser end-to-end 19 (the earlier note of 21 was a miscount: 19 are defined), lint clean.

## 21. Questions written ahead of time (2026-12-07)

The user cannot use a paid Groq tier, so the first test is now written in the background before the user asks for it.

- **What runs:** a `questions.prewarm` background job (`src/assessment/prewarm.js`, started via `src/services/prewarm.service.js`). It consults the knowledge graph (purpose `question.generate`, so the graph rule holds), makes exactly the plan a default 10-question skill test makes, and writes any missing slot into the bank one at a time. A failed slot waits 60 seconds (Groq's per-minute window) and retries once. If the user's daily AI allowance runs out, the job stops at once. It never reserves or exposes questions; it only fills the bank.
- **When it starts:**
  - when onboarding completes, for the newest analysed job description;
  - when a job description is analysed after onboarding;
  - when the test page opens (`POST /api/test/prepare`).
  It skips starting when a job is already queued or running, when the bank already covers the whole test, and, within 24 hours of a run, when the only gaps left are slots that run could not ground (topics with no study material).
- **UI:** the mode-select page shows a banner while the job runs ("...40% done. You can start now, but it will take a few minutes..."), then "Your skill test is ready." Progress comes from `GET /api/test/prepare?jd_id=`.
- **Fix found on the way:** `jobs.start` left a "queued" row behind if enqueueing failed. It now marks that row failed.
- **Tests:** backend 622 (13 unit and 3 integration tests added, including one proving the test is then served entirely from the bank), frontend 39, end-to-end 19, lint clean. Not yet measured against live Groq.


## 22. Frontend redesign: "The Instrument" (2026-12-07)

The whole frontend now uses one design system. The rules and their reasons are in `docs/DESIGN.md`.

**Visual system**
- Three typefaces with fixed meanings:
  - Instrument Serif for the human voice: questions, interpretation, titles.
  - Geist for the interface.
  - Geist Mono for anything measured.
- A warm ink palette with a single volt action colour, and a fixed state vocabulary: proven, claimed, gap, not measured. "Not measured" is drawn hatched or dashed.
- The report is a paper document. Workspaces stay dark.

**Navigation and shell**
- Navigation is grouped as Prepare → Practise → Results. The Prepare group is a checklist.
- A ⌘K / Ctrl+K command palette covers pages and actions.
- A session hydrator restores the resume, job description and onboarding state from the server at sign-in. This fixes a real bug: a returning user on a new device saw "add a job description first".

**Screens**
- **Sign-in:** a split layout with a live knowledge-graph constellation.
- **Practice hub:** a bento grid. Each card animates its mode's mechanism; number keys start a mode; the recommendation logic is "review when anything is due, else the skill test".
- **Skill test:** keyboard-first, with per-question progress segments that fill with each verdict in instant modes, direction-aware transitions, and a gauge on the results screen.
- **Other pages:** re-skinned through the token remap, with serif titles.

**Fixes and performance**
- The study plan no longer shows "17 of 16 hours"; an overbooked phase now says "≈ 17 h planned · 1 h over your 16 h".
- Routes are lazy-loaded. The entry chunk is 276 kB (90 kB gzipped), and the 500 kB warning is gone.

**Tests**
- 10 new frontend tests: palette ranking and keyboard flow, hydration never overwriting the user's choices, hub recommendation and number keys.
- Frontend 49 tests, end-to-end 19 (now run with reduced motion), lint clean.


## 23. Frontend redesign, second edition (2026-12-07)

You liked the colours but not the layout and fonts, and asked for much bigger animations on every page. The details are in `docs/DESIGN.md` sections 1 and 8 to 10.

- **Fonts:** Clash Display (statements) + Satoshi (interface) + Martian Mono (measurements). Instrument Serif and Geist are gone; no italics.
- **Layout:** the sidebar is replaced by a slim auto-hiding header and a magnifying bottom dock (phone: dock plus full-screen menu). A 12-column editorial grid, with `Page`/`Section` anatomy on every screen.
- **Effects:** a WebGL dot field, cursor-reactive particle text, a blend-mode cursor with labels, a route curtain, pointer-origin button fills, a question deck with burst and shake, odometer scores, scroll-linked text, a 3D paper reveal for the report.
- **Every page rebuilt:** sign-in and auth, resume, job description, onboarding, hub, skill test, mock interview, code practice, system design, progress, report (list and paper document), compare jobs, resume feedback, shared report, study guides, share panel.
- **Tests:** frontend lint clean, 49 unit tests, 19 end-to-end tests (axe contrast in a real browser, phone overflow) all pass. `tests/setup.js` now stubs IntersectionObserver, ResizeObserver and canvas for jsdom.
- **Dependency on outside fonts:** Fontshare and Google Fonts are loaded from their CDNs. Offline, the system fallbacks are used.

**Follow-up (2026-12-08): "settled, yet dashing".** You found the cursor and effects overshot and the colours too flashy. Changes:
- Volt softened to `#BFCE63`; ember and gold toned down.
- The custom cursor, all glows and the full-volt row floods removed.
- The route curtain replaced by a short veil plus hairline.
- The WebGL dot field replaced by a static CSS dot grid.
- The dock, tilt, skew, shake and card flick reduced.

Lint is clean, 49 unit tests and 19 end-to-end tests pass (contrast audit included). Rules: `docs/DESIGN.md` section 9.

## 24. Full test sweep: every module, button and feature (2026-12-08)

You asked for every kind of testing across every module, button and feature. Results:

| Suite | Result |
|---|---|
| Backend unit and integration (`backend`, `NODE_ENV=test npx vitest run`) | 624 / 624 pass (32 files) |
| Frontend unit (`npx vitest run`) | 49 / 49 pass |
| Frontend lint (`npx eslint src e2e`) | clean |
| Frontend production build | builds |
| Browser end-to-end (`npx playwright test`, desktop + phone) | 58 / 58 pass (about 9 minutes) |

**New end-to-end specs** (`frontend/e2e/`), all running against the e2e server with the real question writer, real SQL and Python sandboxes, and a stubbed language model and Neo4j:
- `assessments.spec.js`: quick quiz (feedback, answer review, report a question), keyboard play, skill test, exam with early submit, adaptive, review mode, practice hub.
- `prepare.spec.js`: resume profile, job description gap report, a too-short job description, the onboarding wizard.
- `interview.spec.js`: a full panel interview, and leaving one part-way (confirm dialog).
- `results.spec.js`: the report (generate, every section, PDF download checked as a real PDF, list), a missing report, the progress reminder toggle, comparing roles, resume feedback.
- `navigation.spec.js`: every dock link, the command palette (Ctrl+K, search, arrows, Escape, empty result), logo, unknown route, sign-out, registration validation and duplicate email, forgot password (does not reveal whether an account exists), reset password and email verification with bad tokens.
- `crawl.spec.js`: on 12 pages, clicks every visible button, radio, tab and expander on a fresh load and fails on any page error, console error or HTTP 5xx; then follows every in-app link and checks it lands on a real page.
- `responsive.spec.js`: now also covers the phone dock and the full-screen menu (open, go somewhere, close, sign out).
- `journey.spec.js`: tightened to check the profiled role and the matched requirements.

**Real bugs found and fixed:**
- **Streaks and the activity grid used the wrong day near midnight.** Days were cut in the database's time zone, and the streak was counted in UTC, so practice late in the evening could land on the wrong day and break a streak. The browser now sends its time zone; the server checks it against PostgreSQL's list of zones (anything else falls back to UTC, always passed as a parameter), and days are counted on calendar dates in your zone. Two new integration tests.
- **"Submit exam now" disappeared on multiple-choice questions** in exam mode (it only showed on the last question). It now always shows in exams.
- **The e2e server was missing pieces**: background job handlers were never loaded and the question writer was an empty stub, so earlier end-to-end runs could pass without really producing questions. Fixed in `backend/e2e/server.mjs`.

**Not run:** the live model quality evaluation (it spends Groq quota), Firefox and WebKit (need browser downloads), the load test.

**Gap found, then closed (2026-12-09):** deleting your account worked through the API but had no button. There is now an **Account** page (`/account`, reached from the header avatar, the phone menu and the command palette) with your profile, **Download my data** (the JSON export) and **Delete your account**, which needs your password and the word DELETE. A wrong password deletes nothing and keeps you signed in; after deletion you land on sign-in with a one-time notice. Covered by `e2e/account.spec.js` (3 tests, including an axe audit of the open delete form), the button crawler and the accessibility and phone audits. Browser end-to-end total is now 61.

**Git:** the project became a git repository on 2026-12-09 (branch `main`) so it can be pushed to GitHub.
