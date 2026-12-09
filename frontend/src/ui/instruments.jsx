/**
 * Instruments: the product measures readiness, so its signature visuals are measuring instruments.
 * State colours are a fixed vocabulary used everywhere:
 *   volt  = proven (verified by an answer)       gold = claimed, not yet proven
 *   ember = a gap the role needs                 mist (dashed) = unknown: we have not measured it
 */
import { useId } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT } from './motion';

export const STATE_COLOR = { proven: '#BFCE63', claimed: '#DDAE58', gap: '#E27D5B', unknown: '#8299FA' };

/** The mark: a gauge, partly filled. Readiness is measured, not declared. */
export function Logo({ className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="#181816" stroke="rgba(246,243,236,0.1)" />
        <path d="M8.2 22.5A9 9 0 1 1 23.8 22.5" fill="none" stroke="#3A3935" strokeWidth="3" strokeLinecap="round" />
        <path d="M8.2 22.5A9 9 0 0 1 21.5 9.6" fill="none" stroke="#BFCE63" strokeWidth="3" strokeLinecap="round" />
        <circle cx="16" cy="17" r="2.2" fill="#F6F3EC" />
      </svg>
      <span className="font-display text-[17px] font-semibold tracking-[-0.03em] text-white">
        Interview<span className="text-volt-400">AI</span>
      </span>
    </span>
  );
}

const bandColor = (v) => (v >= 75 ? '#BFCE63' : v >= 50 ? '#DDAE58' : '#E27D5B');

/**
 * A 270° instrument dial made of ticks. Lit ticks = the value; an optional hatched band shows the
 * uncertainty either side of it (the graph is never more precise than its evidence).
 */
export function Gauge({ value = 0, spread = 0, size = 220, ticks = 54, label = 'Readiness', light = false }) {
  const reduce = useReducedMotion();
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const c = 100;
  const lit = Math.round((v / 100) * (ticks - 1));
  const lo = Math.round((Math.max(0, v - spread) / 100) * (ticks - 1));
  const hi = Math.round((Math.min(100, v + spread) / 100) * (ticks - 1));
  const color = bandColor(v);
  const idle = light ? 'rgba(20,20,19,0.14)' : 'rgba(246,243,236,0.12)';

  return (
    <svg viewBox="0 0 200 200" width={size} height={size} role="img" aria-label={`${label}: ${Math.round(v)} out of 100`}>
      {Array.from({ length: ticks }, (_, i) => {
        const a = ((135 + (i / (ticks - 1)) * 270) * Math.PI) / 180;
        const major = i % 9 === 0;
        const r1 = 92;
        const r2 = major ? 76 : 81;
        const on = i <= lit;
        const band = spread > 0 && i > lit && i >= lo && i <= hi;
        return (
          <motion.line
            key={i}
            x1={c + Math.cos(a) * r1}
            y1={c + Math.sin(a) * r1}
            x2={c + Math.cos(a) * r2}
            y2={c + Math.sin(a) * r2}
            stroke={on ? color : band ? color : idle}
            strokeOpacity={band ? 0.35 : 1}
            strokeDasharray={band ? '2 2' : undefined}
            strokeWidth={major ? 2.4 : 1.6}
            strokeLinecap="round"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.25, delay: reduce ? 0 : 0.15 + i * (on ? 0.018 : 0.004), ease: EASE_OUT }}
          />
        );
      })}
    </svg>
  );
}

const NODES = [
  { id: 'sd', label: 'System design', x: 205, y: 200, s: 'proven' },
  { id: 'sql', label: 'SQL', x: 92, y: 128, s: 'proven' },
  { id: 'pg', label: 'PostgreSQL', x: 70, y: 250, s: 'claimed' },
  { id: 'kafka', label: 'Kafka', x: 318, y: 98, s: 'gap' },
  { id: 'k8s', label: 'Kubernetes', x: 336, y: 262, s: 'unknown' },
  { id: 'docker', label: 'Docker', x: 262, y: 338, s: 'claimed' },
  { id: 'py', label: 'Python', x: 140, y: 330, s: 'proven' },
  { id: 'api', label: 'API security', x: 205, y: 62, s: 'gap' },
  { id: 'cache', label: 'Caching', x: 345, y: 178, s: 'unknown' },
  { id: 'net', label: 'Networking', x: 110, y: 40, s: 'claimed' },
];
const EDGES = [
  ['sql', 'sd'], ['pg', 'sql'], ['kafka', 'sd'], ['k8s', 'docker'], ['docker', 'sd'], ['py', 'sd'],
  ['api', 'sd'], ['net', 'api'], ['cache', 'sd'], ['k8s', 'sd'], ['pg', 'py'], ['net', 'sql'],
];

/**
 * A living knowledge graph: skills drift, evidence travels along prerequisite edges, and the graph
 * periodically "probes" the skills it is least sure of (the gaps and unknowns) — exactly what the
 * product does when it chooses your questions.
 */
export function Constellation({ className = '' }) {
  const reduce = useReducedMotion();
  const uid = useId().replace(/:/g, '');
  const at = Object.fromEntries(NODES.map((n) => [n.id, n]));
  return (
    <svg viewBox="20 20 440 340" className={className} role="img" aria-label="A knowledge graph of skills: proven, claimed, missing and not yet measured">
      <defs>
        <radialGradient id={`glow-${uid}`}>
          <stop offset="0%" stopColor="#BFCE63" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#BFCE63" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="205" cy="200" r="150" fill={`url(#glow-${uid})`} />
      {EDGES.map(([a, b], i) => {
        const p = at[a];
        const q = at[b];
        const d = `M${p.x},${p.y} L${q.x},${q.y}`;
        return (
          <g key={`${a}-${b}`}>
            <motion.path
              d={d}
              stroke="rgba(246,243,236,0.14)"
              strokeWidth="1"
              fill="none"
              initial={reduce ? false : { pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 1.2, delay: 0.3 + i * 0.07, ease: EASE_OUT }}
            />
            {!reduce && (
              <circle r="1.8" fill="#BFCE63">
                <animateMotion dur={`${3.2 + (i % 4) * 0.9}s`} begin={`${(i * 0.37).toFixed(2)}s`} repeatCount="indefinite" path={d} />
              </circle>
            )}
          </g>
        );
      })}
      {NODES.map((n, i) => {
        const col = STATE_COLOR[n.s];
        const probe = n.s === 'gap' || n.s === 'unknown';
        return (
          <motion.g
            key={n.id}
            initial={reduce ? false : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.7, delay: 0.2 + i * 0.06, ease: EASE_OUT }}
            style={{ transformOrigin: `${n.x}px ${n.y}px` }}
          >
            {probe && !reduce && (
              <circle cx={n.x} cy={n.y} r="6" fill="none" stroke={col} strokeWidth="1">
                <animate attributeName="r" values="6;22" dur="2.6s" begin={`${i * 0.4}s`} repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.7;0" dur="2.6s" begin={`${i * 0.4}s`} repeatCount="indefinite" />
              </circle>
            )}
            <circle
              cx={n.x}
              cy={n.y}
              r={n.id === 'sd' ? 7 : 5}
              fill={n.s === 'unknown' ? '#0F0F0D' : col}
              stroke={col}
              strokeWidth="1.5"
              strokeDasharray={n.s === 'unknown' ? '2 2' : undefined}
            />
            <text x={n.x + 10} y={n.y + 4} fill="rgba(246,243,236,0.62)" fontSize="10.5" fontFamily="Martian Mono, monospace">
              {n.label}
            </text>
          </motion.g>
        );
      })}
    </svg>
  );
}

/** The legend for the state vocabulary, used beside any graph view. */
export function StateLegend({ className = '' }) {
  const items = [
    ['proven', 'Proven'],
    ['claimed', 'Claimed'],
    ['gap', 'Gap'],
    ['unknown', 'Not measured'],
  ];
  return (
    <ul className={`flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-ink-400 ${className}`}>
      {items.map(([k, l]) => (
        <li key={k} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={k === 'unknown' ? { border: `1.5px dashed ${STATE_COLOR[k]}` } : { background: STATE_COLOR[k] }}
          />
          {l}
        </li>
      ))}
    </ul>
  );
}
