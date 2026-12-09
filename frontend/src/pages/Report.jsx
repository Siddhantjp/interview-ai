import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowUpRight, Download, FileText, Info, Loader2, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { downloadReportPdf, generateReport, getReport, listReports } from '../api/reportApi';
import { useSession } from '../context/SessionContext';
import SharePanel from '../components/SharePanel';
import SourceLink from '../components/SourceLink';
import { EASE_OUT, InView, Odometer, ScrollWords, Title, useReducedMotion } from '../ui/motion';
import { Empty, ErrorNote, Page, Section as DeskSection, Spinner } from '../ui/page';

const VERDICT_INK = { ready: 'text-volt-800', nearly_ready: 'text-volt-800', developing: 'text-gold-700', early_stage: 'text-ember-700' };
const STATUS_TEXT = {
  verified_strong: 'Strong (assessed)', verified_ok: 'Solid (assessed)', verified_weak: 'Weak (assessed)',
  claimed_unverified: 'Claimed, not verified', self_reported: 'Self-rated only', doubtful_claim: 'Claimed, low self-rating', missing: 'No evidence',
};
const ACTION = { learn: 'Learn', strengthen: 'Strengthen', deepen: 'Deepen', verify: 'Verify' };
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

export default function Report() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { session } = useSession();
  const [report, setReport] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (id) setReport(await getReport(id));
      else {
        setReport(null);
        setHistory(await listReports());
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const build = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await generateReport({ jd_id: session.jdId, ...(session.resumeId && { resume_id: session.resumeId }) });
      navigate(`/report/${r.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    setError(null);
    try {
      const blob = await downloadReportPdf(report.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `interview-readiness-${new Date(report.generated_at).toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError({ message: 'The PDF could not be downloaded. Please try again.' });
    } finally {
      setDownloading(false);
    }
  };

  if (loading) return <Spinner label="Loading reports" />;

  // ── No report chosen: build one or open an old one ───────────────────────────
  if (!id) {
    return (
      <Page
        index="03"
        section="Results"
        title="Readiness|*report.*"
        meta={history.length ? `${history.length} on file` : 'none yet'}
        lede="How ready you are for the role, what you are good at, and exactly what to learn next. Built from your knowledge graph, your tests and your mock interview."
        aside={
          session?.jdId ? (
            <div className="panel p-6">
              <p className="text-sm leading-relaxed text-ink-300">
                A new report uses everything you have done so far for your current job description. More practice first means a more reliable result.
              </p>
              <button onClick={build} disabled={busy} className="btn-primary mt-5 w-full justify-center py-4" data-cursor="Build">
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Building your report…
                  </>
                ) : (
                  <>
                    <FileText className="h-4 w-4" /> Generate report
                  </>
                )}
              </button>
            </div>
          ) : (
            <p className="text-[15px] text-ink-300">
              Add a job description first:{' '}
              <Link className="link-draw text-volt-400" to="/job">
                go to job description
              </Link>
              .
            </p>
          )
        }
      >
        {error && <ErrorNote className="mb-8">{error.message}</ErrorNote>}
        <DeskSection n="01" label="Previous reports" note="Newest first. Each one is a snapshot: what you knew then, measured against that job.">
          {history.length === 0 ? (
            <Empty title="No reports yet.">Generate your first one above. It takes about half a minute.</Empty>
          ) : (
            <ul className="border-t border-white/10">
              {history.map((h, i) => (
                <HistoryRow key={h.id} h={h} i={i} />
              ))}
            </ul>
          )}
        </DeskSection>
      </Page>
    );
  }

  if (!report) {
    return (
      <Empty
        className="mt-10"
        title={error?.message || 'Report not found.'}
        action={
          <Link to="/report" className="btn-ghost">
            Back to reports
          </Link>
        }
      />
    );
  }

  const r = report;
  const rd = r.readiness;
  const iv = r.interview;
  const phases = r.plan.phases;
  const tone = rd.score == null ? 'text-ink-700' : rd.score >= 70 ? 'text-volt-800' : rd.score >= 45 ? 'text-gold-700' : 'text-ember-700';

  return (
    <div className="pb-10">
      {/* Controls live on the desk, not on the document */}
      <div className="sticky top-16 z-20 -mx-[var(--gutter)] mb-8 flex flex-wrap items-center justify-between gap-3 bg-ink-950/80 px-[var(--gutter)] py-3 backdrop-blur-xl">
        <Link to="/report" className="label link-draw hover:text-white">
          ← All reports
        </Link>
        <div className="flex flex-wrap gap-2">
          <button onClick={download} disabled={downloading} className="btn-primary" data-cursor="PDF">
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download PDF
          </button>
          <Link to="/report" className="btn-ghost">
            <RefreshCw className="h-4 w-4" /> New report
          </Link>
          <Link to="/mode" className="btn-ghost">
            Practise
          </Link>
        </div>
      </div>
      {error && <ErrorNote className="mb-6">{error.message}</ErrorNote>}

      <PaperRise>
        <article className="paper overflow-hidden rounded-[32px] shadow-[0_60px_140px_-40px_rgba(0,0,0,0.95)]">
          {/* Masthead */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-paper-line px-8 py-4 font-mono text-[11px] uppercase tracking-eyebrow text-ink-600 md:px-14">
            <span>InterviewAI · Readiness report</span>
            <span>
              No. {r.id.slice(0, 6)} · {fmtDate(r.generated_at)}
            </span>
          </div>

          {/* The reading: a giant score that rolls into place, the verdict beside it */}
          <header className="relative overflow-hidden px-8 pb-12 pt-10 md:px-14 md:pb-16 md:pt-14">
            <p className="font-mono text-[11px] uppercase tracking-eyebrow text-ink-600">Readiness for</p>
            <Title
              as="h1"
              text={r.role}
              className="mt-4 max-w-[18ch] break-words font-display text-[clamp(2.6rem,6.4vw,5.75rem)] font-semibold leading-[0.92] tracking-[-0.03em] text-[#141413]"
            />
            {r.company && <p className="mt-3 font-display text-2xl font-medium text-ink-600 md:text-3xl">{r.company}</p>}

            <div className="mt-12 grid items-end gap-10 md:grid-cols-12">
              <div className="md:col-span-7">
                <div className={`flex items-start font-display font-semibold leading-[0.8] tracking-[-0.05em] ${tone}`}>
                  <span className="text-[clamp(7rem,19vw,15rem)]">{rd.score != null ? <Odometer value={rd.score} delay={0.4} /> : 'n/a'}</span>
                  <span className="ml-3 mt-4 font-mono text-sm font-normal tracking-normal text-ink-600">/100</span>
                </div>
                <ScoreRule score={rd.score ?? 0} />
              </div>
              <div className="md:col-span-5">
                <p className="font-mono text-[11px] uppercase tracking-eyebrow text-ink-600">Verdict</p>
                <p className={`mt-2 font-display text-4xl font-semibold tracking-[-0.025em] md:text-5xl ${VERDICT_INK[rd.verdict] || 'text-ink-700'}`}>{rd.verdict_label || 'Not enough information'}</p>
                <p className="mt-4 font-mono text-[11.5px] leading-relaxed text-ink-600">
                  confidence {rd.confidence} · {rd.verified_share}% backed by assessed results
                  {rd.interview_score != null && ` · interview ${rd.interview_score}/100`}
                </p>
              </div>
            </div>
          </header>

          <Section n="01" title="Summary">
            <ScrollWords text={r.narrative.summary} className="font-display text-[22px] font-medium leading-[1.4] tracking-[-0.01em] text-[#141413] md:text-[28px]" dim={0.18} />
            {r.narrative.generated_by === 'rules' && (
              <p className="mt-3 flex items-center gap-1.5 font-mono text-[11px] text-ink-600">
                <Info className="h-3 w-3" /> Written from your numbers without the AI writer, which was unavailable.
              </p>
            )}
            {rd.notes.length > 0 && (
              <ul className="mt-6 space-y-1.5 border-l-2 border-gold-600 pl-4 text-sm text-ink-700">
                {rd.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </Section>

          {r.progress && (
            <Section n="··" title="Since your last report">
              <p className="flex items-center gap-2 text-[15px]">
                {r.progress.readiness_delta >= 0 ? <TrendingUp className="h-4 w-4 text-volt-800" /> : <TrendingDown className="h-4 w-4 text-ember-700" />}
                Readiness {r.progress.readiness_delta > 0 ? 'up' : r.progress.readiness_delta < 0 ? 'down' : 'unchanged'}
                {r.progress.readiness_delta !== 0 && ` ${Math.abs(r.progress.readiness_delta)} points`} (was {r.progress.previous_readiness}, on {fmtDate(r.progress.previous_date)}).
              </p>
              <ul className="mt-3 space-y-1 font-mono text-[12px]">
                {r.progress.improved.map((s) => (
                  <li key={s.skill} className="text-volt-800">
                    ↑ {s.skill}: {s.from ?? 'no evidence'} → {s.to}
                  </li>
                ))}
                {r.progress.regressed.map((s) => (
                  <li key={s.skill} className="text-ember-700">
                    ↓ {s.skill} slipped: {s.from} → {s.to}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <div className="grid border-t border-paper-line md:grid-cols-2">
            <div className="px-8 py-10 md:border-r md:border-paper-line md:px-14">
              <h2 className="mb-4 font-mono text-[11px] uppercase tracking-eyebrow text-volt-800">What you are good at</h2>
              <NumberedList items={r.narrative.strengths} />
            </div>
            <div className="border-t border-paper-line px-8 py-10 md:border-t-0 md:px-14">
              <h2 className="mb-4 font-mono text-[11px] uppercase tracking-eyebrow text-ember-700">What to work on first</h2>
              <NumberedList items={r.narrative.priorities} />
            </div>
          </div>

          <Section n="02" title="Skills against the job description">
            {r.requirements.length === 0 && <p className="text-sm text-ink-600">The job description lists no requirements we could use.</p>}
            <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-ink-600">
              {Object.entries(STATE_LABEL).map(([k, l]) => (
                <span key={k} className="inline-flex items-center gap-1.5">
                  <StateDot state={k} /> {l}
                </span>
              ))}
            </div>
            <div className="divide-y divide-paper-line">
              {r.requirements.map((q) => (
                <SkillRow
                  key={q.name}
                  label={q.display}
                  must={q.importance === 'must_have'}
                  state={stateOf(q.status)}
                  value={q.level}
                  hint={`${STATUS_TEXT[q.status] || q.status}${q.weak_prerequisites?.length ? ` · review first: ${q.weak_prerequisites.join(', ')}` : ''}`}
                />
              ))}
            </div>
          </Section>

          <Section n="03" title="Practice assessments">
            {r.assessments.count === 0 ? (
              <p className="text-[15px] text-ink-700">
                None completed yet for this role.{' '}
                <Link to="/mode" className="underline underline-offset-2">
                  Take a quiz or test
                </Link>{' '}
                to verify your level.
              </p>
            ) : (
              <>
                <p className="mb-2 font-mono text-[12px] text-ink-600">
                  {r.assessments.count} completed{r.assessments.average != null && ` · average ${r.assessments.average}/10`}
                </p>
                <div className="divide-y divide-paper-line">
                  {r.assessments.per_skill.slice(0, 12).map((s) => (
                    <SkillRow key={s.skill} label={s.skill} value={s.score} hint={`${s.questions} question${s.questions === 1 ? '' : 's'}`} />
                  ))}
                </div>
              </>
            )}
            {r.due_reviews > 0 && (
              <p className="mt-4 font-mono text-[12px] text-ink-600">
                {r.due_reviews} question{r.due_reviews === 1 ? ' is' : 's are'} due for spaced-repetition review.{' '}
                <Link to="/test?mode=review" className="text-[#141413] underline underline-offset-2">
                  Review now
                </Link>
              </p>
            )}
          </Section>

          <Section n="04" title="Mock interview">
            {!iv ? (
              <p className="text-[15px] text-ink-700">
                Not taken yet. A mock interview adds your technical depth under questioning, behavioural answers and communication to this report.{' '}
                <Link to="/interview" className="underline underline-offset-2">
                  Start one
                </Link>
              </p>
            ) : (
              <>
                <p className="mb-2 font-mono text-[12px] text-ink-600">
                  overall {iv.overall}/10 · {fmtDate(iv.completed_at)}
                </p>
                <div className="divide-y divide-paper-line">
                  {[['Technical', iv.dimensions.technical], ['Behavioural', iv.dimensions.behavioural], ['Role fit', iv.dimensions.role_fit], ['Communication', iv.dimensions.communication]]
                    .filter(([, v]) => v != null)
                    .map(([label, v]) => (
                      <SkillRow key={label} label={label} value={v} />
                    ))}
                </div>
                {iv.summary && <p className="mt-6 font-display text-[22px] font-medium leading-snug tracking-[-0.01em]">{iv.summary}</p>}
                <div className="mt-5 grid gap-6 sm:grid-cols-2">
                  {iv.strengths.length > 0 && (
                    <div>
                      <p className="mb-2 font-mono text-[11px] uppercase tracking-eyebrow text-volt-800">Strengths shown</p>
                      <NumberedList items={iv.strengths} />
                    </div>
                  )}
                  {iv.improvements.length > 0 && (
                    <div>
                      <p className="mb-2 font-mono text-[11px] uppercase tracking-eyebrow text-ember-700">To improve</p>
                      <NumberedList items={iv.improvements} />
                    </div>
                  )}
                </div>
                {iv.graph_insights.length > 0 && (
                  <ul className="mt-5 space-y-1 font-mono text-[12px] text-mist-800">
                    {iv.graph_insights.map((g) => (
                      <li key={g}>◇ {g}</li>
                    ))}
                  </ul>
                )}
                {iv.note && (
                  <p className="mt-4 flex items-start gap-1.5 font-mono text-[11px] text-ink-600">
                    <Info className="mt-0.5 h-3 w-3 shrink-0" /> {iv.note}
                  </p>
                )}
              </>
            )}
          </Section>

          <Section n="05" title="Your study plan">
            <p className="mb-6 text-sm text-ink-600">{r.plan.note}</p>
            {phases.length === 0 && <p className="text-[15px]">Nothing to add: you meet the requirements we could measure.</p>}
            <ol className="relative space-y-8 border-l border-paper-line pl-8">
              {phases.map((ph) => {
                const over = ph.planned_hours - ph.capacity_hours;
                return (
                  <li key={ph.phase} className="relative">
                    <span className="absolute -left-[41px] top-0 grid h-[18px] w-[18px] place-items-center rounded-full border border-[#141413] bg-paper font-mono text-[9px]">{ph.phase}</span>
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-display text-3xl font-semibold tracking-[-0.025em]">Weeks {ph.weeks}</p>
                      <p className="font-mono text-[11px] text-ink-600">
                        {over > 0 ? `≈ ${ph.planned_hours} h planned · ${over} h over your ${ph.capacity_hours} h` : `≈ ${ph.planned_hours} of ${ph.capacity_hours} hours`}
                      </p>
                    </div>
                    <ul className="space-y-4">
                      {ph.items.map((it) => (
                        <li key={it.name}>
                          <p className="text-[15px]">
                            <span className="mr-2 rounded bg-[#141413] px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-paper">{ACTION[it.action]}</span>
                            {it.skill} <span className="font-mono text-[12px] text-ink-600">· ~{it.hours} h</span>
                          </p>
                          {it.reason && <p className="mt-1 text-[13px] text-ink-600">{it.reason}</p>}
                          {it.resources.map((res) => (
                            <p key={res.title} className="mt-1 text-[13px]">
                              <SourceLink url={res.url} className="break-all underline decoration-ink-400 underline-offset-2 hover:decoration-[#141413]">
                                {res.title}
                              </SourceLink>
                            </p>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ol>
            {r.plan.later.length > 0 && (
              <div className="mt-8">
                <p className="mb-2 font-mono text-[11px] uppercase tracking-eyebrow text-ink-600">Later</p>
                <NumberedList items={r.plan.later.map((i) => `${i.title} (~${i.hours} h)`)} />
              </div>
            )}
            {r.narrative.next_steps?.length > 0 && (
              <div className="mt-8">
                <p className="mb-2 font-mono text-[11px] uppercase tracking-eyebrow text-ink-600">Next steps</p>
                <NumberedList items={r.narrative.next_steps} />
              </div>
            )}
          </Section>

          <footer className="border-t border-paper-line bg-paper-deep px-8 py-5 font-mono text-[11px] leading-relaxed text-ink-600 md:px-14">
            Checked against your knowledge graph (consultation {r.graph.consultation_id.slice(0, 8)}). Readiness is computed from the skills this job requires, weighted by importance; the written summary is explanatory only.
          </footer>
        </article>
      </PaperRise>

      <div className="mt-8">
        <SharePanel reportId={r.id} />
      </div>
    </div>
  );
}

function Section({ n, title, children }) {
  return (
    <section className="border-t border-paper-line px-8 py-12 md:grid md:grid-cols-12 md:gap-8 md:px-14">
      <h2 className="mb-6 md:col-span-3 md:mb-0">
        <span aria-hidden="true" data-n={n} className="block font-display text-5xl font-semibold leading-none tracking-[-0.04em] text-[#141413]/15 before:content-[attr(data-n)]" />
        <span className="mt-3 block font-mono text-[11px] uppercase tracking-eyebrow text-ink-700">{title}</span>
      </h2>
      <div className="min-w-0 md:col-span-9">{children}</div>
    </section>
  );
}

function NumberedList({ items }) {
  return (
    <ol className="space-y-3">
      {items.map((x, i) => (
        <li key={x} className="flex gap-3 text-[15px] leading-relaxed">
          <span className="pt-[3px] font-mono text-[11px] text-ink-600">{String(i + 1).padStart(2, '0')}</span>
          <span>{x}</span>
        </li>
      ))}
    </ol>
  );
}

const STATE_FILL = { proven: '#96B614', claimed: '#C4820C', gap: '#C93A15', unknown: '#4C5DCC' };
const STATE_LABEL = { proven: 'Proven', claimed: 'Claimed', gap: 'Gap', unknown: 'Not measured' };
const stateOf = (status) =>
  ({ verified_strong: 'proven', verified_ok: 'proven', verified_weak: 'gap', claimed_unverified: 'claimed', doubtful_claim: 'claimed', self_reported: 'unknown', missing: 'gap' })[status] || 'unknown';

function StateDot({ state }) {
  return (
    <span
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={state === 'unknown' ? { border: `1.5px dashed ${STATE_FILL.unknown}` } : { background: STATE_FILL[state] }}
      aria-hidden="true"
    />
  );
}

/** One measured row: the bar is solid where there is evidence and hatched where there is none. */
function SkillRow({ label, value, hint, state, must }) {
  const fill = value == null ? null : value >= 7.5 ? STATE_FILL.proven : value >= 5 ? STATE_FILL.claimed : STATE_FILL.gap;
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-2 py-3.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)_56px]">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-[15px]">
          {state && <StateDot state={state} />}
          <span className="truncate">{label}</span>
          {must && <span className="shrink-0 rounded-full border border-[#141413]/20 px-1.5 font-mono text-[9.5px] uppercase tracking-wider text-ink-700">must</span>}
        </p>
        {hint && <p className="mt-0.5 truncate text-[12.5px] text-ink-600">{hint}</p>}
      </div>
      <div
        className="order-3 col-span-2 h-1.5 overflow-hidden rounded-full bg-[#141413]/[0.08] sm:order-none sm:col-span-1"
        role="img"
        aria-label={`${label}: ${value ?? 'no evidence'}${value == null ? '' : ' out of 10'}`}
      >
        {value == null ? (
          <div className="hatch h-full w-full text-[#141413]/25" />
        ) : (
          <motion.div
            className="h-full rounded-full"
            style={{ background: fill }}
            initial={{ width: 0 }}
            whileInView={{ width: `${value * 10}%` }}
            viewport={{ once: true, margin: '-40px' }}
            transition={{ duration: 1, ease: [0.23, 1, 0.32, 1] }}
          />
        )}
      </div>
      <span className="text-right font-mono text-[13px] tabular">{value == null ? '—' : `${value}/10`}</span>
    </div>
  );
}

/** A history row: the score rolls in, a volt bar sweeps across on hover. */
function HistoryRow({ h, i }) {
  return (
    <InView as="li" delay={Math.min(i, 8) * 0.05} className="border-b border-white/10">
      <Link to={`/report/${h.id}`} data-cursor="Open" className="group relative grid grid-cols-[auto_1fr_auto] items-center gap-5 overflow-hidden py-6 sm:gap-8">
        <span aria-hidden="true" className="absolute inset-0 origin-left scale-x-0 bg-white/[0.035] transition-transform duration-500 ease-out group-hover:scale-x-100" />
        <span className="relative font-mono text-[11px] text-ink-400 transition-colors group-hover:text-volt-300">{String(i + 1).padStart(2, '0')}</span>
        <span className="relative min-w-0">
          <span className="block truncate font-display text-2xl font-semibold tracking-[-0.02em] text-white md:text-4xl">
            {h.role_title || 'Report'}
            {h.company && <span className="text-ink-400"> · {h.company}</span>}
          </span>
          <span className="mt-1 block font-mono text-[11px] text-ink-400">{fmtDate(h.created_at)}</span>
        </span>
        <span className="relative flex items-center gap-4">
          <span className="font-display text-3xl font-semibold tabular text-white md:text-5xl">{h.readiness == null ? 'n/a' : `${h.readiness}/100`}</span>
          <ArrowUpRight className="h-6 w-6 text-ink-500 transition-[transform,color] duration-300 group-hover:-rotate-45 group-hover:text-volt-400" aria-hidden="true" />
        </span>
      </Link>
    </InView>
  );
}

/** The document rises off the desk and settles, like paper being slid across. */
function PaperRise({ children }) {
  const reduce = useReducedMotion();
  if (reduce) return children;
  return (
    <motion.div
      initial={{ opacity: 0, y: 120, rotateX: 18, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, rotateX: 0, scale: 1 }}
      transition={{ duration: 1.2, ease: EASE_OUT }}
      style={{ transformPerspective: 1400, transformOrigin: '50% 0%' }}
    >
      {children}
    </motion.div>
  );
}

/** A 0–100 rule with ticks; the marker slides to the score. */
function ScoreRule({ score }) {
  const reduce = useReducedMotion();
  return (
    <div className="relative mt-8 h-8" aria-hidden="true">
      <div className="absolute inset-x-0 top-3 h-px bg-[#141413]/20" />
      {Array.from({ length: 11 }, (_, k) => (
        <span key={k} className="absolute top-1 h-4 w-px bg-[#141413]/30" style={{ left: `${k * 10}%` }} />
      ))}
      <motion.span
        className="absolute top-0 h-7 w-[3px] -translate-x-1/2 rounded-full bg-[#141413]"
        initial={reduce ? false : { left: '0%' }}
        animate={{ left: `${score}%` }}
        transition={{ duration: 1.8, ease: EASE_OUT, delay: 0.5 }}
        style={reduce ? { left: `${score}%` } : undefined}
      />
      <span className="absolute -bottom-2 left-0 font-mono text-[10px] text-ink-600">0</span>
      <span className="absolute -bottom-2 right-0 font-mono text-[10px] text-ink-600">100</span>
    </div>
  );
}
