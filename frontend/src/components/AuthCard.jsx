import { Link } from 'react-router-dom';
import { AlertCircle, Loader2, ArrowRight } from 'lucide-react';
import { Logo, StateLegend } from '../ui/instruments';
import { Reveal, Scramble, Title, VelocityMarquee } from '../ui/motion';
import { DotField, ParticleText } from '../ui/fx';

const ROLES = ['Backend Engineer', 'Data Engineer', 'Platform Engineer', 'ML Engineer', 'Frontend Engineer', 'Site Reliability', 'Data Analyst', 'Security Engineer'];
const WORDS = ['Measured.', 'Grounded.', 'Untimed.', 'Ready.'];

/** The three promises, stated as readings rather than marketing. */
const READOUTS = [
  ['01', 'The graph chooses', 'Every question targets what your role needs and your evidence has not yet proven.'],
  ['02', 'Grounded', 'Questions are written from real documentation and checked before you see them.'],
  ['03', 'No clock', 'Nothing is timed. You are measured on what you know, not how fast you type.'],
];

/**
 * The sign-in family: a full-bleed split. Left, a stage — a living dot-matrix field and a word made of
 * particles that keeps re-forming (push it around with the pointer). Right, the one thing to do now.
 */
export function AuthCard({ title, subtitle, children, footer }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-12">
      <section className="relative hidden overflow-hidden border-r hairline lg:col-span-7 lg:flex lg:flex-col" aria-label="About InterviewAI">
        <div className="absolute inset-0 opacity-90 [mask-image:radial-gradient(ellipse_at_60%_45%,black_20%,transparent_75%)]">
          <DotField cell={12} />
        </div>
        <div className="relative z-10 flex items-center justify-between p-10 xl:p-12">
          <Link to="/login" className="w-fit" aria-label="InterviewAI home">
            <Logo />
          </Link>
          <Scramble text="Interview readiness, measured" className="label text-ink-300" delay={0.3} />
        </div>

        <div className="relative z-10 flex flex-1 flex-col justify-center px-10 xl:px-12">
          <div className="h-[clamp(130px,19vh,210px)] w-full">
            <ParticleText words={WORDS} interval={2600} step={4} />
          </div>
          <p className="sr-only">Measured. Grounded. Untimed. Ready.</p>
          <Reveal delay={0.4} className="mt-8 max-w-xl">
            <p className="font-display text-[clamp(1.8rem,2.6vw,2.6rem)] font-medium leading-[1.02] tracking-[-0.03em] text-white">
              Know exactly where you stand <span className="text-ink-400">for the job you want — and what to do next.</span>
            </p>
          </Reveal>
        </div>

        <div className="relative z-10 px-10 pb-8 xl:px-12">
          <StateLegend className="mb-7" />
          <dl className="grid grid-cols-3 gap-8">
            {READOUTS.map(([n, t, d], i) => (
              <Reveal key={n} delay={0.6 + i * 0.08}>
                <dt className="mb-2 flex items-baseline gap-2 text-sm font-bold text-white">
                  <span className="font-mono text-[10px] font-normal text-volt-400">{n}</span>
                  {t}
                </dt>
                <dd className="text-[13px] leading-relaxed text-ink-400">{d}</dd>
              </Reveal>
            ))}
          </dl>
        </div>
        <VelocityMarquee
          items={ROLES}
          baseSpeed={50}
          className="relative z-10 border-t hairline py-5"
          itemClassName="font-display text-[44px] font-semibold leading-none tracking-tight outline-text"
        />
      </section>

      <section className="relative flex items-center justify-center px-6 py-14 sm:px-10 lg:col-span-5">
        <div className="w-full max-w-[400px]">
          <div className="mb-10 lg:hidden">
            <Logo />
            <div className="mt-8 h-24 w-full">
              <ParticleText words={WORDS} interval={2600} step={3} />
            </div>
          </div>
          <Title text={title} className="display-lg" />
          {subtitle && (
            <Reveal delay={0.25}>
              <p className="mt-4 text-[16px] leading-relaxed text-ink-400">{subtitle}</p>
            </Reveal>
          )}
          <Reveal delay={0.35} className="mt-10">
            {children}
          </Reveal>
          {footer && (
            <Reveal delay={0.45} className="mt-9 border-t hairline pt-6 text-sm text-ink-400">
              {footer}
            </Reveal>
          )}
        </div>
      </section>
    </div>
  );
}

export function Field({ label, id, error, hint, ...props }) {
  return (
    <div>
      <label htmlFor={id} className="label mb-2.5 block">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined}
        className={`input py-3.5 ${error ? '!border-ember-400/60' : ''}`}
        {...props}
      />
      {error ? (
        <p id={`${id}-err`} className="mt-2 text-xs text-ember-300">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-2 text-xs text-ink-400">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function FormError({ message }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-2xl border border-ember-400/25 bg-ember-500/10 px-4 py-3 text-sm text-ember-200">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function SubmitButton({ loading, children }) {
  return (
    <button type="submit" disabled={loading} className="btn-primary group w-full py-4 text-[15px]">
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {children}
      {!loading && <ArrowRight className="h-4 w-4 transition-transform duration-300 ease-out group-hover:translate-x-1" aria-hidden="true" />}
    </button>
  );
}

/** Map backend validation details ([{path,message}]) to { field: message }. */
export function fieldErrors(err) {
  const out = {};
  for (const d of err?.details || []) if (d.path && !out[d.path]) out[d.path] = d.message;
  return out;
}
