import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { getResumeFeedback, listJobDescriptions } from '../api/productApi';
import { useSession } from '../context/SessionContext';
import { InView, Odometer } from '../ui/motion';
import { Empty, ErrorNote, Meter, Page, Section, Working } from '../ui/page';

export default function ResumeFeedback() {
  const { session } = useSession();
  const [jds, setJds] = useState([]);
  const [jdId, setJdId] = useState(session?.jdId || '');
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    listJobDescriptions()
      .then((r) => setJds(r.filter((j) => j.status === 'ready')))
      .catch(() => {});
  }, []);

  if (!session?.resumeId) {
    return (
      <Empty
        className="mt-10"
        title="Nothing to review yet."
        action={
          <Link to="/" className="btn-primary">
            Go to Resume
          </Link>
        }
      >
        Upload your resume first, on the Resume page.
      </Empty>
    );
  }
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setOut(await getResumeFeedback({ resume_id: session.resumeId, ...(jdId && { jd_id: jdId }) }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      index="03"
      section="Resume tips"
      title="Sharpen the|*paper.*"
      lede="Checks your resume, and optionally measures it against a job. Suggested rewrites only reword what you already wrote: where a number would help, you fill it in."
      aside={
        <div className="panel p-6">
          <label htmlFor="rf-job" className="label">
            Against a job (optional)
          </label>
          <select id="rf-job" value={jdId} onChange={(e) => setJdId(e.target.value)} className="input mt-3">
            <option value="">No job: general checks only</option>
            {jds.map((j) => (
              <option key={j.id} value={j.id}>
                {j.role_title || 'Untitled role'}
                {j.company ? ` · ${j.company}` : ''}
              </option>
            ))}
          </select>
          <button onClick={run} disabled={busy} className="btn-primary mt-5 w-full justify-center py-4" data-cursor="Review">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Review my resume
          </button>
        </div>
      }
    >
      {error && <ErrorNote className="mb-8">{error.message}</ErrorNote>}
      {busy && !out && <Working title="Reading your resume" detail="Running the checks, then asking the coach to reword what you already wrote." />}

      {out && (
        <>
          <Section n="01" label="Checks" note={`${out.checks.filter((c) => c.ok).length} of ${out.checks.length} passed.`}>
            <div className="mb-8 flex items-end gap-6">
              <p className="font-display text-[clamp(5rem,12vw,10rem)] font-semibold leading-[0.8] tracking-[-0.05em] text-white">
                <Odometer value={out.score} />
                <span className="text-volt-400">%</span>
              </p>
              <p className="label mb-3">passed</p>
            </div>
            <Meter value={out.score} className="mb-8" />
            <ul className="border-t border-white/10">
              {out.checks.map((c, i) => (
                <InView as="li" key={c.id} delay={i * 0.04} className="flex items-start gap-4 border-b border-white/10 py-4">
                  {c.ok ? (
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-volt-400 text-ink-950">
                      <Check className="h-3.5 w-3.5" aria-label="Passed" />
                    </span>
                  ) : (
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-gold-400 text-gold-400">
                      <X className="h-3.5 w-3.5" aria-label="Needs attention" />
                    </span>
                  )}
                  <span className={`text-[15px] leading-relaxed ${c.ok ? 'text-ink-300' : 'text-white'}`}>{c.message}</span>
                </InView>
              ))}
            </ul>
          </Section>

          {out.job_description_id && (
            <Section n="02" label="Missing from your resume" note="Skills the job asks for that your resume never mentions.">
              {out.missing_keywords.length === 0 ? (
                <p className="display-sm text-volt-400">Everything the job asks for appears somewhere in your resume.</p>
              ) : (
                <>
                  <ul className="flex flex-wrap gap-3">
                    {out.missing_keywords.map((k, i) => (
                      <InView
                        as="li"
                        key={k.skill}
                        delay={i * 0.05}
                        y={20}
                        className={`rounded-full border px-4 py-2 font-display text-lg font-medium ${k.importance === 'must_have' ? 'border-ember-400/50 bg-ember-500/10 text-ember-200' : 'border-white/15 text-ink-200'}`}
                      >
                        {k.skill}
                        {k.importance === 'must_have' && ' · must-have'}
                      </InView>
                    ))}
                  </ul>
                  <p className="mt-6 text-sm text-ink-400">Mention one only if you really have the experience. Do not add skills you do not have.</p>
                </>
              )}
            </Section>
          )}

          {out.coaching_error && <ErrorNote className="my-8">{out.coaching_error}</ErrorNote>}
          {out.coaching && (
            <Section n="03" label="Coaching" note="Text in [brackets] is a placeholder for a real figure from you.">
              <p className="text-[17px] leading-relaxed text-ink-200">{out.coaching.summary}</p>
              <div className="mt-8 space-y-5">
                {out.coaching.rewrites.map((r, i) => (
                  <InView key={r.original} delay={i * 0.08} className="grid overflow-hidden rounded-[24px] border border-white/10 md:grid-cols-2">
                    <div className="border-b border-white/10 p-6 md:border-b-0 md:border-r">
                      <p className="label mb-3">Before</p>
                      <p className="text-[15px] leading-relaxed text-ink-400 line-through decoration-ember-400/60">{r.original}</p>
                    </div>
                    <div className="bg-volt-400/[0.05] p-6">
                      <p className="label mb-3 text-volt-400">After</p>
                      <p className="text-[15px] leading-relaxed text-white">{r.improved}</p>
                      <p className="mt-3 text-[13px] text-ink-400">{r.why}</p>
                    </div>
                  </InView>
                ))}
              </div>
              {out.coaching.suggestions.length > 0 && (
                <ol className="mt-8 space-y-3">
                  {out.coaching.suggestions.map((s, i) => (
                    <li key={s} className="flex gap-4 text-[15px] text-ink-200">
                      <span className="pt-1 font-mono text-[11px] text-volt-400">{String(i + 1).padStart(2, '0')}</span>
                      {s}
                    </li>
                  ))}
                </ol>
              )}
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
