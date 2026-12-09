/**
 * Page anatomy. Every screen is built the same way, so you always know where to look:
 *
 *   (02) PRACTISE ────────────────────────────────── meta        ← where you are (index line draws in)
 *   Giant statement, assembling letter by letter                  ← what this screen is for
 *   lede (cols 1–5)                        aside (cols 8–12)      ← why, and the one thing to do
 *   ─────────────────────────────────────────────────────────
 *   (01) Section label  │  content (cols 4–12)                    ← labels stick while you scroll
 *
 * A 12-column grid with visible guides (see Ambient) gives the asymmetry its order.
 */
import { AlertCircle, Loader2 } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { DrawLine, EASE_OUT, Odometer, Reveal, Scramble, Title } from './motion';

export function Page({ index, section, title, lede, aside, meta, children, className = '', titleClassName = 'display-xl' }) {
  return (
    <div className={className}>
      <header className="relative pb-12 pt-6 lg:pb-16 lg:pt-10">
        <div className="label flex items-center gap-3">
          {index && <Scramble text={`(${index})`} className="text-volt-400" />}
          {section && <Scramble text={section} delay={0.1} />}
          <DrawLine className="min-w-8 flex-1" delay={0.1} />
          {meta && <span className="hidden max-w-[45%] truncate sm:inline">{meta}</span>}
        </div>
        <Title text={title} className={`${titleClassName} mt-7 max-w-[16ch] lg:mt-10`} />
        {(lede || aside) && (
          <div className="mt-10 grid items-end gap-8 lg:mt-12 lg:grid-cols-12">
            {lede && (
              <Reveal delay={0.35} className="text-[17px] leading-relaxed text-ink-300 lg:col-span-5">
                {lede}
              </Reveal>
            )}
            {aside && (
              <Reveal delay={0.5} className="lg:col-span-5 lg:col-start-8">
                {aside}
              </Reveal>
            )}
          </div>
        )}
      </header>
      {children}
    </div>
  );
}

export function Section({ n, label, note, children, className = '', id, aside }) {
  return (
    <section id={id} className={`relative grid gap-6 py-12 lg:grid-cols-12 lg:gap-8 lg:py-16 ${className}`}>
      <DrawLine className="absolute inset-x-0 top-0" />
      <div className="lg:col-span-3">
        <div className="lg:sticky lg:top-24">
          <h2 className="label text-ink-300">
            {n && <span className="mr-2 text-volt-400">({n})</span>}
            {label}
          </h2>
          {note && <p className="mt-3 max-w-[30ch] text-sm leading-relaxed text-ink-400">{note}</p>}
          {aside && <div className="mt-5">{aside}</div>}
        </div>
      </div>
      <div className="min-w-0 lg:col-span-9">{children}</div>
    </section>
  );
}

/** A measured value: mono label, display-weight number, optional unit and footnote. */
export function Stat({ label, value, unit, sub, tone = 'text-white', roll = true, className = '' }) {
  const numeric = Number.isFinite(Number(value)) && value !== null && value !== '';
  return (
    <div className={className}>
      <p className="label">{label}</p>
      <p className={`mt-3 flex items-baseline gap-1.5 font-display text-[clamp(2.6rem,4.4vw,4rem)] font-semibold leading-none tracking-tightest ${tone}`}>
        {numeric && roll ? <Odometer value={value} /> : <span className="tabular">{value ?? '—'}</span>}
        {unit && <span className="font-mono text-sm font-normal tracking-normal text-ink-400">{unit}</span>}
      </p>
      {sub && <p className="mt-2 text-[13px] text-ink-400">{sub}</p>}
    </div>
  );
}

/** Long work in progress: a giant statement, a scan line, and (when known) how far along it is. */
export function Working({ title = 'Working', detail, progress, className = '' }) {
  const reduce = useReducedMotion();
  const p = Number.isFinite(Number(progress)) ? Math.max(0, Math.min(100, Number(progress))) : null;
  return (
    <div className={`py-10 ${className}`} role="status" aria-live="polite">
      <div className="flex items-end justify-between gap-6">
        <p className="display-lg">
          {title}
          <span className="inline-block w-[0.6em] animate-caret text-volt-400" aria-hidden="true">
            _
          </span>
        </p>
        {p !== null && <p className="font-mono text-[clamp(2rem,5vw,4.5rem)] leading-none text-volt-400 tabular">{Math.round(p)}%</p>}
      </div>
      <div className="relative mt-8 h-[3px] overflow-hidden rounded-full bg-white/10">
        {p !== null ? (
          <motion.div className="absolute inset-y-0 left-0 rounded-full bg-volt-400" initial={false} animate={{ width: `${p}%` }} transition={{ duration: reduce ? 0 : 0.8, ease: EASE_OUT }} />
        ) : (
          <div className="absolute inset-y-0 left-0 w-1/3 animate-scan rounded-full bg-gradient-to-r from-transparent via-volt-400 to-transparent" />
        )}
      </div>
      {detail && <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-ink-300">{detail}</p>}
    </div>
  );
}

export function Spinner({ label = 'Loading', className = '' }) {
  return (
    <div className={`flex items-center gap-3 py-16 text-ink-400 ${className}`} role="status">
      <Loader2 className="h-4 w-4 animate-spin text-volt-400" aria-hidden="true" />
      <span className="label">{label}</span>
    </div>
  );
}

export function ErrorNote({ children, className = '' }) {
  if (!children) return null;
  return (
    <div role="alert" className={`flex items-start gap-3 rounded-2xl border border-ember-400/30 bg-ember-500/10 px-4 py-3 text-sm text-ember-200 ${className}`}>
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Nothing here yet: one sentence and the one action that fixes it. */
export function Empty({ title, children, action, className = '' }) {
  return (
    <div className={`relative overflow-hidden rounded-[28px] border border-dashed border-white/15 px-6 py-14 text-center sm:px-12 ${className}`}>
      <p className="display-sm mx-auto max-w-xl">{title}</p>
      {children && <div className="mx-auto mt-3 max-w-xl text-[15px] leading-relaxed text-ink-400">{children}</div>}
      {action && <div className="mt-7 flex justify-center">{action}</div>}
    </div>
  );
}

/** Segmented choice with a sliding indicator (a layoutId pill). */
export function Segmented({ options, value, onChange, label, id = 'seg', className = '' }) {
  return (
    <div role="group" aria-label={label} className={`inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 ${className}`}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className={`relative rounded-full px-4 py-1.5 text-[13px] font-medium transition-colors duration-200 ${active ? 'text-ink-950' : 'text-ink-300 hover:text-white'}`}
          >
            {active && <motion.span layoutId={`${id}-pill`} className="absolute inset-0 -z-0 rounded-full bg-volt-400" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            <span className="relative z-10 inline-flex items-center gap-1.5">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A horizontal measurement bar that fills when it scrolls into view. */
export function Meter({ value, max = 100, tone = 'bg-volt-400', className = '', delay = 0, label }) {
  const reduce = useReducedMotion();
  const pct = Math.max(0, Math.min(100, (Number(value) / max) * 100 || 0));
  return (
    <div className={`relative h-1.5 overflow-hidden rounded-full bg-white/[0.08] ${className}`} role={label ? 'img' : undefined} aria-label={label}>
      <motion.div
        className={`absolute inset-y-0 left-0 rounded-full ${tone}`}
        initial={reduce ? false : { width: 0 }}
        whileInView={{ width: `${pct}%` }}
        viewport={{ once: true }}
        transition={{ duration: 1.1, ease: EASE_OUT, delay }}
        style={reduce ? { width: `${pct}%` } : undefined}
      />
    </div>
  );
}
