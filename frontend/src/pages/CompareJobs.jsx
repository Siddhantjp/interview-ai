import { useEffect, useState } from 'react';
import { Check, Loader2, Trophy } from 'lucide-react';
import { motion } from 'motion/react';
import { compareJobs, listJobDescriptions } from '../api/productApi';
import { EASE_OUT, InView, Odometer, Tilt } from '../ui/motion';
import { Empty, ErrorNote, Meter, Page, Section, Spinner } from '../ui/page';

const tone = (s) => (s == null ? 'text-ink-400' : s >= 65 ? 'text-volt-400' : s >= 45 ? 'text-gold-400' : 'text-ember-400');
const bar = (s) => (s == null ? 'bg-ink-500' : s >= 65 ? 'bg-volt-400' : s >= 45 ? 'bg-gold-400' : 'bg-ember-400');

export default function CompareJobs() {
  const [jds, setJds] = useState(null);
  const [picked, setPicked] = useState([]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    listJobDescriptions()
      .then((r) => setJds(r.filter((j) => j.status === 'ready')))
      .catch(setError);
  }, []);

  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 4 ? [...p, id] : p));
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await compareJobs(picked));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!jds && !error) return <Spinner label="Loading your jobs" />;

  return (
    <Page
      index="03"
      section="Results"
      title="Which job|are you *closest* to?"
      titleClassName="display-lg"
      lede="Pick two to four job descriptions to see how ready you are for each, and which gaps are worth closing first because several jobs need them."
      meta={jds ? `${jds.length} analysed` : undefined}
    >
      {error && <ErrorNote className="mb-8">{error.message}</ErrorNote>}

      {jds && jds.length < 2 && (
        <Empty title="Not enough to compare yet.">You need at least two analysed job descriptions to compare. Add another on the Job Description page.</Empty>
      )}

      {jds && jds.length >= 2 && (
        <Section n="01" label="Choose 2 to 4" note={`${picked.length} picked. A fifth pick is ignored.`}>
          <fieldset>
            <legend className="sr-only">Choose 2 to 4</legend>
            <ul className="border-t border-white/10">
              {jds.map((j, i) => {
                const on = picked.includes(j.id);
                const order = picked.indexOf(j.id);
                return (
                  <li key={j.id} className="border-b border-white/10">
                    <label className="group relative flex cursor-pointer items-center gap-5 overflow-hidden py-5 text-white">
                      <motion.span
                        aria-hidden="true"
                        className="absolute inset-0 origin-left border-l-2 border-volt-400 bg-volt-400/[0.06]"
                        initial={false}
                        animate={{ scaleX: on ? 1 : 0 }}
                        transition={{ duration: 0.55, ease: EASE_OUT }}
                      />
                      <input type="checkbox" checked={on} onChange={() => toggle(j.id)} className="peer sr-only" />
                      <span className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-full border font-mono text-[11px] peer-focus-visible:ring-2 peer-focus-visible:ring-white ${on ? 'border-volt-400 bg-volt-400 text-ink-950' : 'border-white/25 text-ink-400'}`}>
                        {on ? order + 1 : String(i + 1).padStart(2, '0')}
                      </span>
                      <span className="relative min-w-0 flex-1 truncate font-display text-xl font-semibold tracking-[-0.02em] md:text-3xl">
                        {j.role_title || 'Untitled role'}
                        {j.company && <span className="text-ink-400"> · {j.company}</span>}
                      </span>
                      <span className={`relative hidden font-mono text-[11px] sm:inline text-ink-400`}>{new Date(j.created_at).toLocaleDateString()}</span>
                      {on && <Check className="relative h-5 w-5 text-volt-400" aria-hidden="true" />}
                    </label>
                  </li>
                );
              })}
            </ul>
            <button onClick={run} disabled={busy || picked.length < 2} className="btn-primary mt-8 px-8 py-4" data-cursor="Compare">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Compare {picked.length >= 2 ? `${picked.length} jobs` : ''}
            </button>
          </fieldset>
        </Section>
      )}

      {result && (
        <>
          <Section n="02" label="Side by side" note={result.note}>
            <div className={`grid gap-5 ${result.jobs.length > 2 ? 'md:grid-cols-2 xl:grid-cols-3' : 'md:grid-cols-2'}`}>
              {result.jobs.map((j, i) => {
                const best = result.best_fit?.jd_id === j.jd_id;
                return (
                  <InView key={j.jd_id} delay={i * 0.12} y={60}>
                    <Tilt max={3} className={`relative h-full overflow-hidden rounded-[28px] border p-7 ${best ? 'border-volt-400/60 bg-volt-400/[0.06]' : 'border-white/10 bg-ink-900/70'}`}>
                      {best && (
                        <span className="mb-5 inline-flex items-center gap-1.5 rounded-full bg-volt-400 px-3 py-1 font-mono text-[10.5px] uppercase tracking-eyebrow text-ink-950">
                          <Trophy className="h-3.5 w-3.5" aria-hidden="true" /> {result.best_fit.clear ? 'Closest to ready' : 'Slightly ahead'}
                        </span>
                      )}
                      <h2 className="font-display text-2xl font-semibold leading-tight tracking-[-0.02em] text-white">{j.role}</h2>
                      {j.company && <p className="mt-1 text-sm text-ink-400">{j.company}</p>}
                      <p className={`mt-6 flex items-baseline gap-2 font-display text-[5.5rem] font-semibold leading-[0.85] tracking-[-0.05em] ${tone(j.readiness.score)}`}>
                        {j.readiness.score == null ? 'n/a' : <Odometer value={j.readiness.score} delay={0.2 + i * 0.12} />}
                        <span className="font-mono text-sm font-normal tracking-normal text-ink-400"> / 100 · {j.readiness.verdict}</span>
                      </p>
                      <Meter value={j.readiness.score ?? 0} tone={bar(j.readiness.score)} className="mt-5" delay={0.3 + i * 0.12} />
                      <p className="mt-4 font-mono text-[11px] leading-relaxed text-ink-400">
                        Confidence {j.readiness.confidence}; {j.readiness.verified_share}% backed by assessments
                      </p>
                      {j.must_have_gaps.length > 0 && <p className="mt-5 text-sm text-ember-300">Must-have gaps: {j.must_have_gaps.join(', ')}</p>}
                      {j.strengths.length > 0 && <p className="mt-2 text-sm text-volt-300">Strong in: {j.strengths.join(', ')}</p>}
                      {j.top_gaps.length > 0 && (
                        <ul className="mt-5 space-y-1.5 border-t border-white/10 pt-4 text-sm text-ink-200">
                          {j.top_gaps.map((g) => (
                            <li key={g.skill} className="flex gap-2">
                              <span className="text-ink-500" aria-hidden="true">→</span>
                              <span>
                                {g.skill} <span className="text-ink-400">({g.kind}{g.importance === 'must_have' ? ', must-have' : ''})</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Tilt>
                  </InView>
                );
              })}
            </div>
          </Section>

          {result.shared_gaps.length > 0 && (
            <Section n="03" label="Gaps worth closing first" note="These skills are below your level in more than one of the jobs, so learning them helps several applications at once.">
              <ul className="border-t border-white/10">
                {result.shared_gaps.map((g, i) => (
                  <InView as="li" key={g.skill} delay={i * 0.06} className="flex flex-wrap items-baseline justify-between gap-3 border-b border-white/10 py-5">
                    <span className="font-display text-2xl font-semibold tracking-[-0.02em] text-white md:text-4xl">{g.skill}</span>
                    <span className="font-mono text-[12px] text-ink-300">
                      — needed by {g.jobs} jobs{g.must_have_in ? `, must-have in ${g.must_have_in}` : ''}
                    </span>
                  </InView>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
