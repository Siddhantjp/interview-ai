import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowRight, ArrowUpRight, Flame } from 'lucide-react';
import { getJdCoverage, getProgress, setReminders } from '../api/productApi';
import { useSession } from '../context/SessionContext';
import { Page, Section, Spinner, ErrorNote } from '../ui/page';
import { EASE_OUT, InView, Odometer, useReducedMotion } from '../ui/motion';
import { ParticleText } from '../ui/fx';

const fmt = (d) => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const DAY = 86400000;

function Stat({ label, value, sub, to }) {
  return (
    <Link to={to} className="group block border-t hairline pt-5">
      <p className="label flex items-center justify-between">
        {label}
        <ArrowUpRight className="h-3.5 w-3.5 text-ink-500 transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-volt-400" aria-hidden="true" />
      </p>
      <p className="mt-4 font-display text-[clamp(3rem,5vw,4.5rem)] font-semibold leading-none tracking-[-0.04em] text-white">
        <Odometer value={value} />
      </p>
      {sub && <p className="mt-2 font-mono text-[11px] text-ink-400">{sub}</p>}
    </Link>
  );
}

/** Readiness over time: the line draws itself, the area under it fills, then each reading lands. */
function Trend({ series }) {
  const reduce = useReducedMotion();
  if (series.length < 2) return <p className="text-sm text-ink-400">Generate a report at different times to see your readiness change.</p>;
  const w = 900;
  const h = 260;
  const pad = 22;
  const x = (i) => pad + (i * (w - 2 * pad)) / (series.length - 1);
  const y = (v) => h - pad - (v / 100) * (h - 2 * pad);
  const line = series.map((s, i) => `${i ? 'L' : 'M'}${x(i)},${y(s.readiness)}`).join(' ');
  const area = `${line} L${x(series.length - 1)},${h - pad} L${x(0)},${h - pad} Z`;
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`Readiness over time: ${series.map((s) => `${s.readiness} on ${fmt(s.date)}`).join(', ')}`}>
        <defs>
          <linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#BFCE63" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#BFCE63" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[25, 50, 75].map((g) => (
          <g key={g}>
            <line x1={pad} x2={w - pad} y1={y(g)} y2={y(g)} stroke="rgba(246,243,236,0.07)" strokeDasharray="3 5" />
            <text x={w - pad} y={y(g) - 6} textAnchor="end" fontSize="10" fill="rgba(246,243,236,0.4)" fontFamily="Martian Mono, monospace">
              {g}
            </text>
          </g>
        ))}
        <motion.path d={area} fill="url(#trend-fill)" initial={reduce ? false : { opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 1, delay: 0.9 }} />
        <motion.path
          d={line}
          fill="none"
          stroke="#BFCE63"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={reduce ? false : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true }}
          transition={{ duration: 1.6, ease: [0.77, 0, 0.175, 1] }}
        />
        {series.map((s, i) => (
          <motion.g key={s.id} initial={reduce ? false : { opacity: 0, scale: 0 }} whileInView={{ opacity: 1, scale: 1 }} viewport={{ once: true }} transition={{ type: 'spring', stiffness: 400, damping: 18, delay: 0.3 + (i / series.length) * 1.4 }} style={{ transformOrigin: `${x(i)}px ${y(s.readiness)}px` }}>
            <circle cx={x(i)} cy={y(s.readiness)} r="9" fill="#BFCE63" opacity="0.15" />
            <circle cx={x(i)} cy={y(s.readiness)} r="4.5" fill="#0F0F0D" stroke="#BFCE63" strokeWidth="2" />
          </motion.g>
        ))}
      </svg>
      <p className="mt-3 font-mono text-[11px] text-ink-400">{series.map((s) => `${s.readiness} (${fmt(s.date)})`).join('  ·  ')}</p>
    </div>
  );
}

/** Eight weeks of days: lit if you practised. The grid ripples in from the oldest day. */
function ActivityGrid({ days, today }) {
  const reduce = useReducedMotion();
  const set = new Set((days || []).map((d) => String(d).slice(0, 10)));
  // Calendar days in the user's zone: the server's "today" when it sent one, else the browser's local date.
  const local = new Date();
  const end = today || `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const cells = Array.from({ length: 56 }, (_, i) => {
    const key = new Date(endMs - (55 - i) * DAY).toISOString().slice(0, 10);
    return { key, on: set.has(key) };
  });
  return (
    <div className="grid w-fit grid-flow-col grid-rows-7 gap-1.5" role="img" aria-label={`${cells.filter((c) => c.on).length} active days in the last 8 weeks`}>
      {cells.map((c, i) => (
        <motion.span
          key={c.key}
          title={c.key}
          className={`h-4 w-4 rounded-[4px] ${c.on ? 'bg-volt-400' : 'bg-white/[0.06]'}`}
          initial={reduce ? false : { opacity: 0, scale: 0.3 }}
          whileInView={{ opacity: 1, scale: 1 }}
          viewport={{ once: true }}
          transition={{ duration: 0.35, ease: EASE_OUT, delay: i * 0.012 }}
        />
      ))}
    </div>
  );
}

export default function Progress() {
  const { session } = useSession();
  const reduce = useReducedMotion();
  const [d, setD] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getProgress().then(setD).catch(setError);
    if (session?.jdId) getJdCoverage(session.jdId).then(setCoverage).catch(() => {});
  }, [session?.jdId]);

  const toggle = async () => {
    setSaving(true);
    try {
      const r = await setReminders(!d.preferences.reminders);
      setD({ ...d, preferences: r });
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  if (error && !d) return <ErrorNote className="mx-auto mt-16 max-w-xl">{error.message}</ErrorNote>;
  if (!d) return <Spinner label="Loading progress" />;
  const max = Math.max(1, ...d.weekly_tests.map((w) => w.tests));
  const latest = d.readiness.latest;
  const on = d.preferences.reminders;

  return (
    <Page
      index="03"
      section="Results"
      title="Your|*progress.*"
      aside={
        <div>
          <p className="label">Readiness now</p>
          {latest != null ? (
            <>
              <div className="h-[clamp(110px,16vh,170px)]" aria-hidden="true">
                {reduce ? <p className="font-display text-[8rem] font-semibold leading-none text-volt-400">{latest}</p> : <ParticleText words={[String(latest)]} step={3} />}
              </div>
              <p className="sr-only">{latest} out of 100</p>
            </>
          ) : (
            <p className="display-sm mt-3 text-ink-300">No report yet</p>
          )}
          {d.readiness.change != null && (
            <p className={`mt-2 font-mono text-[12px] ${d.readiness.change >= 0 ? 'text-volt-300' : 'text-ember-300'}`}>
              {d.readiness.change >= 0 ? '+' : ''}
              {d.readiness.change} points since your first report
            </p>
          )}
        </div>
      }
      lede={
        <span className="flex items-center gap-2 text-gold-300" title="Days in a row with some practice">
          <Flame className="h-4 w-4 shrink-0" aria-hidden="true" />
          {d.activity.streak_days}-day streak · {d.activity.active_days_last_14} active days in the last 14
        </span>
      }
    >
      <ErrorNote className="mb-6">{error?.message}</ErrorNote>

      <Section n="01" label="Evidence produced" note="Every one of these wrote into your knowledge graph.">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
          <Stat label="Tests completed" value={d.totals.tests.completed} sub={d.totals.tests.average != null ? `average ${d.totals.tests.average}/10` : null} to="/mode" />
          <Stat label="Mock interviews" value={d.totals.interviews.completed} sub={d.totals.interviews.average != null ? `average ${d.totals.interviews.average}/10` : null} to="/interview" />
          <Stat label="Design rounds" value={d.totals.design_rounds.completed} sub={d.totals.design_rounds.average != null ? `average ${d.totals.design_rounds.average}/10` : null} to="/design" />
          <Stat label="Coding problems solved" value={d.totals.coding.solved} sub={`${d.totals.coding.submissions} submissions`} to="/practice/code" />
        </div>
      </Section>

      <Section
        n="02"
        label="Readiness over time"
        aside={
          <Link to="/report" className="btn-ghost">
            Generate a new report <ArrowRight className="h-4 w-4" />
          </Link>
        }
      >
        <Trend series={d.readiness.series} />
      </Section>

      <Section n="03" label="Rhythm" note="Little and often beats long and rare: memory is built by spacing.">
        <div className="grid gap-12 lg:grid-cols-2">
          <div>
            <p className="label mb-5">Last 8 weeks</p>
            <ActivityGrid days={d.activity.days} today={d.activity.today} />
          </div>
          <div>
            <p className="label mb-5">Tests per week</p>
            {d.weekly_tests.length === 0 ? (
              <p className="text-sm text-ink-400">No tests in the last 8 weeks.</p>
            ) : (
              <ul className="flex h-40 items-end gap-3">
                {d.weekly_tests.map((w, i) => (
                  <li key={w.week} className="flex h-full flex-1 flex-col items-center justify-end gap-2">
                    <span className="font-mono text-[10.5px] text-ink-200 tabular">{w.tests}</span>
                    <motion.span
                      className="w-full rounded-t-lg bg-volt-400"
                      style={{ originY: 1 }}
                      initial={reduce ? false : { height: 0 }}
                      whileInView={{ height: `${(w.tests / max) * 100}%` }}
                      viewport={{ once: true }}
                      transition={{ type: 'spring', stiffness: 160, damping: 18, delay: i * 0.08 }}
                      title={`${w.tests} tests · ${w.average ?? '-'}/10`}
                    />
                    <span className="font-mono text-[10px] text-ink-400">{fmt(w.week)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>

      <Section n="04" label="Reviews" note="At most one e-mail a day, only to verified addresses.">
        <div className="flex flex-wrap items-end justify-between gap-8">
          <div>
            <p className="font-display text-[clamp(3rem,5vw,4.5rem)] font-semibold leading-none tracking-[-0.04em] text-white">
              <Odometer value={d.reviews.due} />
              <span className="ml-3 font-mono text-sm font-normal tracking-normal text-ink-400">due now</span>
            </p>
            <p className="mt-3 text-sm text-ink-300">
              {d.reviews.due} due now, {d.reviews.scheduled} scheduled in total.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {d.reviews.due > 0 && (
              <Link to="/test?mode=review" className="btn-primary px-6 py-3">
                Review now <ArrowRight className="h-4 w-4" />
              </Link>
            )}
            <button onClick={toggle} disabled={saving} className="flex items-center gap-3 rounded-full border border-white/10 py-2 pl-2 pr-4 text-sm text-ink-200 transition-colors hover:border-white/25 disabled:opacity-60" aria-pressed={on}>
              <span className={`relative h-6 w-11 rounded-full transition-colors duration-300 ${on ? 'bg-volt-400' : 'bg-white/15'}`} aria-hidden="true">
                <motion.span className="absolute top-1 h-4 w-4 rounded-full bg-ink-950" initial={false} animate={{ left: on ? 24 : 4 }} transition={{ type: 'spring', stiffness: 500, damping: 30 }} />
              </span>
              E-mail reminders when reviews are due: <strong className="text-white">{on ? 'on' : 'off'}</strong>
            </button>
          </div>
        </div>
      </Section>

      {coverage?.summary && (
        <Section
          n="05"
          label={`Where your questions come from: ${coverage.role || 'your job'}`}
          note={`${coverage.summary.covered} of ${coverage.required} required skills have cited reference material (${coverage.summary.grounded_share}%). Skills without it get questions that do not cite a source.`}
        >
          <ul className="grid gap-x-10 sm:grid-cols-2">
            {coverage.skills.slice(0, 12).map((s, i) => (
              <InView as="li" key={s.name} y={8} delay={i * 0.03} className="flex items-baseline justify-between gap-3 border-b hairline py-3 text-sm">
                <span className="text-ink-100">
                  {s.display}
                  {s.importance === 'must_have' && <span className="text-ink-400"> · must-have</span>}
                </span>
                <span className={`font-mono text-[11px] ${s.level === 'good' ? 'text-volt-300' : s.level === 'thin' ? 'text-gold-300' : 'text-ember-300'}`}>
                  {s.level === 'none' ? 'no sources' : s.level === 'thin' ? `thin (${s.chunks})` : `${s.chunks} passages`}
                </span>
              </InView>
            ))}
          </ul>
        </Section>
      )}

      {d.usage && d.usage.limit > 0 && (
        <p className="mt-6 font-mono text-[11px] text-ink-400">
          AI allowance, last 24 hours: {d.usage.used.toLocaleString()} of {d.usage.limit.toLocaleString()} units used.
        </p>
      )}
    </Page>
  );
}
