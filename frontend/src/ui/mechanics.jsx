/**
 * Each practice mode, shown as its mechanism rather than described. A user who watches a card for two
 * seconds understands the rule of that mode (Krug: don't make me think; Norman: a visible conceptual model).
 * They animate while `active` (hover / focus) and rest on a meaningful still frame otherwise.
 */
import { motion, useReducedMotion } from 'motion/react';
import { EASE_IN_OUT, EASE_OUT } from './motion';

const VOLT = '#BFCE63';
const EMBER = '#E27D5B';
const IDLE = 'rgba(246,243,236,0.10)';
const DIM = 'rgba(246,243,236,0.38)';

const useLive = (active) => {
  const reduce = useReducedMotion();
  return active && !reduce;
};

/** Quiz: every answer is marked the moment you give it. */
export function QuizMechanic({ active }) {
  const live = useLive(active);
  const marks = [1, 1, 0, 1, 1];
  return (
    <div className="flex h-full items-center gap-2" aria-hidden="true">
      {marks.map((ok, i) => (
        <motion.div
          key={i}
          className="grid h-9 w-9 place-items-center rounded-lg border font-mono text-sm"
          initial={false}
          animate={
            live
              ? { backgroundColor: [IDLE, IDLE, ok ? VOLT : EMBER, ok ? VOLT : EMBER], color: ['#0000', '#0000', '#0F0F0D', '#0F0F0D'], borderColor: [IDLE, DIM, '#0000', '#0000'] }
              : { backgroundColor: i < 2 ? (ok ? VOLT : EMBER) : 'rgba(0,0,0,0)', color: i < 2 ? '#0F0F0D' : '#0000', borderColor: i < 2 ? '#0000' : IDLE }
          }
          transition={live ? { duration: 3.2, times: [0, i * 0.15 + 0.05, i * 0.15 + 0.1, 1], repeat: Infinity, ease: 'linear' } : { duration: 0.3 }}
        >
          {ok ? '✓' : '✗'}
        </motion.div>
      ))}
    </div>
  );
}

/** Test and exam: answers stay neutral; the verdict arrives all at once at the end. */
export function SealedMechanic({ active, count = 10, sealed = false }) {
  const live = useLive(active);
  const result = Array.from({ length: count }, (_, i) => [0, 3, 6, 7].includes(i % 9) ? 0 : 1);
  return (
    <div className="flex h-full items-end gap-[6px]" aria-hidden="true">
      {result.map((ok, i) => {
        const fillAt = 0.05 + (i / count) * 0.6;
        const h = 28 + ((i * 37) % 30);
        return (
          <motion.div
            key={i}
            className="w-[6px] shrink-0 rounded-full"
            style={{ height: h, transformOrigin: 'bottom' }}
            initial={false}
            animate={
              live
                ? { backgroundColor: [IDLE, IDLE, DIM, DIM, ok ? VOLT : EMBER, ok ? VOLT : EMBER], scaleY: [0.4, 0.4, 1, 1, 1, 1] }
                : { backgroundColor: sealed ? DIM : ok ? VOLT : EMBER, scaleY: 1, opacity: sealed ? 0.6 : 0.9 }
            }
            transition={live ? { duration: sealed ? 5 : 4, times: [0, fillAt, fillAt + 0.04, 0.74, 0.78 + i * 0.006, 1], repeat: Infinity, ease: 'linear' } : { duration: 0.3 }}
          />
        );
      })}
    </div>
  );
}

/** Adaptive: difficulty steps up after a right answer, down after a wrong one, closing in on your level. */
export function AdaptiveMechanic({ active }) {
  const live = useLive(active);
  const pts = [[0, 50], [28, 50], [28, 30], [56, 30], [56, 14], [84, 14], [84, 34], [112, 34], [112, 24], [140, 24], [140, 31], [168, 31], [168, 27], [220, 27]];
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
  return (
    <svg viewBox="0 0 220 64" className="h-full w-full" aria-hidden="true">
      <motion.path
        d="M0,6 L220,22 L220,32 L0,60 Z"
        fill="url(#adaptive-hatch)"
        initial={false}
        animate={{ opacity: live ? [0, 0.9, 0.9] : 0.6 }}
        transition={{ duration: 3.6, repeat: live ? Infinity : 0 }}
      />
      <defs>
        <pattern id="adaptive-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke="rgba(130,153,250,0.35)" strokeWidth="1" />
        </pattern>
      </defs>
      <line x1="0" y1="27" x2="220" y2="27" stroke={VOLT} strokeOpacity="0.35" strokeDasharray="3 4" />
      <motion.path
        d={d}
        fill="none"
        stroke={VOLT}
        strokeWidth="2"
        strokeLinejoin="round"
        initial={false}
        animate={{ pathLength: live ? [0, 1, 1] : 1 }}
        transition={{ duration: 3.6, times: [0, 0.8, 1], repeat: live ? Infinity : 0, ease: EASE_IN_OUT }}
      />
      <text x="218" y="22" textAnchor="end" fill="rgba(246,243,236,0.5)" fontSize="8" fontFamily="Martian Mono, monospace">
        your level
      </text>
    </svg>
  );
}

/** Review: the forgetting curve. Each review restores recall, and recall then fades more slowly. */
export function ReviewMechanic({ active }) {
  const live = useLive(active);
  const seg = (x0, w, k) => {
    const out = [];
    for (let t = 0; t <= 1.0001; t += 0.1) out.push(`L${(x0 + t * w).toFixed(1)},${(8 + 48 * (1 - Math.exp(-k * t))).toFixed(1)}`);
    return out.join(' ');
  };
  const d = `M0,8 ${seg(0, 40, 2.6)} L40,8 ${seg(40, 60, 1.4)} L100,8 ${seg(100, 120, 0.7)}`;
  return (
    <svg viewBox="0 0 220 64" className="h-full w-full" aria-hidden="true">
      <line x1="0" y1="56" x2="220" y2="56" stroke={IDLE} />
      <motion.path
        d={d}
        fill="none"
        stroke={VOLT}
        strokeWidth="2"
        initial={false}
        animate={{ pathLength: live ? [0, 1, 1] : 1 }}
        transition={{ duration: 3.4, times: [0, 0.85, 1], repeat: live ? Infinity : 0, ease: 'linear' }}
      />
      {[40, 100].map((x, i) => (
        <motion.circle
          key={x}
          cx={x}
          cy="8"
          r="3.2"
          fill={VOLT}
          initial={false}
          animate={{ scale: live ? [0, 0, 1.6, 1] : 1, opacity: live ? [0, 0, 1, 1] : 1 }}
          transition={{ duration: 3.4, times: [0, 0.18 + i * 0.27, 0.22 + i * 0.27, 1], repeat: live ? Infinity : 0 }}
        />
      ))}
      <text x="218" y="50" textAnchor="end" fill="rgba(246,243,236,0.5)" fontSize="8" fontFamily="Martian Mono, monospace">
        fades slower each time
      </text>
    </svg>
  );
}

const CODE = ['SELECT email', 'FROM users', 'GROUP BY email', 'HAVING COUNT(*) > 1;'];

/** Code: you write, hidden tests run, a pass becomes evidence. */
export function CodeMechanic({ active }) {
  const live = useLive(active);
  return (
    <div className="flex h-full flex-col justify-center font-mono text-[11px] leading-[1.55]" aria-hidden="true">
      {CODE.map((line, i) => (
        <div key={line} className="flex">
          <span className="w-5 text-ink-500">{i + 1}</span>
          <motion.span
            className="overflow-hidden whitespace-nowrap text-ink-200"
            initial={false}
            animate={{ width: live ? ['0ch', '0ch', `${line.length}ch`, `${line.length}ch`] : `${line.length}ch` }}
            transition={{ duration: 4, times: [0, i * 0.16, i * 0.16 + 0.15, 1], repeat: live ? Infinity : 0, ease: 'linear' }}
          >
            {line}
          </motion.span>
        </div>
      ))}
      <motion.div
        className="mt-1.5 text-volt-400"
        initial={false}
        animate={{ opacity: live ? [0, 0, 1, 1] : 1 }}
        transition={{ duration: 4, times: [0, 0.72, 0.76, 1], repeat: live ? Infinity : 0 }}
      >
        ✓ 4/4 hidden tests
      </motion.div>
    </div>
  );
}

const BOXES = [
  { x: 2, y: 22, label: 'Client' },
  { x: 62, y: 22, label: 'LB' },
  { x: 122, y: 6, label: 'Service' },
  { x: 122, y: 40, label: 'Cache' },
  { x: 182, y: 22, label: 'DB' },
];
const LINKS = [[0, 1], [1, 2], [2, 3], [2, 4]];

/** System design: components appear, then the flows between them. */
export function DesignMechanic({ active }) {
  const live = useLive(active);
  const mid = (b) => [b.x + 18, b.y + 9];
  return (
    <svg viewBox="0 0 222 62" className="h-full w-full" aria-hidden="true">
      {LINKS.map(([a, b], i) => {
        const [x1, y1] = mid(BOXES[a]);
        const [x2, y2] = mid(BOXES[b]);
        return (
          <motion.line
            key={`${a}${b}`}
            x1={x1 + 18}
            y1={y1}
            x2={x2 - 18}
            y2={y2}
            stroke={VOLT}
            strokeOpacity="0.7"
            initial={false}
            animate={{ pathLength: live ? [0, 0, 1, 1] : 1 }}
            transition={{ duration: 3.6, times: [0, 0.4 + i * 0.1, 0.48 + i * 0.1, 1], repeat: live ? Infinity : 0 }}
          />
        );
      })}
      {BOXES.map((b, i) => (
        <motion.g
          key={b.label}
          initial={false}
          animate={{ opacity: live ? [0, 0, 1, 1] : 1 }}
          transition={{ duration: 3.6, times: [0, i * 0.06, i * 0.06 + 0.06, 1], repeat: live ? Infinity : 0, ease: EASE_OUT }}
        >
          <rect x={b.x} y={b.y} width="36" height="18" rx="4" fill="#181816" stroke="rgba(246,243,236,0.25)" />
          <text x={b.x + 18} y={b.y + 12} textAnchor="middle" fill="rgba(246,243,236,0.75)" fontSize="7.5" fontFamily="Martian Mono, monospace">
            {b.label}
          </text>
        </motion.g>
      ))}
    </svg>
  );
}

/** Interview: a panel takes turns; whoever is speaking has a voice. */
export function InterviewMechanic({ active }) {
  const live = useLive(active);
  const panel = ['M', 'D', 'A'];
  return (
    <div className="flex h-full items-center gap-5" aria-hidden="true">
      {panel.map((p, i) => (
        <div key={p} className="flex items-center gap-2">
          <motion.span
            className="grid h-9 w-9 place-items-center rounded-full border font-display text-sm font-semibold"
            initial={false}
            animate={
              live
                ? { borderColor: Array.from({ length: 4 }, (_, k) => (k === i ? VOLT : 'rgba(246,243,236,0.15)')), color: Array.from({ length: 4 }, (_, k) => (k === i ? VOLT : DIM)) }
                : { borderColor: i === 0 ? VOLT : 'rgba(246,243,236,0.15)', color: i === 0 ? VOLT : DIM }
            }
            transition={{ duration: 4.8, repeat: live ? Infinity : 0, ease: 'linear', times: [0, 0.33, 0.66, 1] }}
          >
            {p}
          </motion.span>
          <span className="flex h-6 items-center gap-[2px]">
            {[0, 1, 2, 3].map((b) => (
              <motion.span
                key={b}
                className="w-[2px] rounded-full bg-volt-400"
                initial={false}
                animate={
                  live
                    ? { height: [2, 2 + ((b * 7 + i * 5) % 16), 3, 2 + ((b * 5 + 9) % 18), 2], opacity: Array.from({ length: 5 }, (_, k) => (Math.floor((k / 5) * 3) === i ? 1 : 0.15)) }
                    : { height: i === 0 ? 4 + b * 3 : 2, opacity: i === 0 ? 1 : 0.2 }
                }
                transition={{ duration: 4.8, repeat: live ? Infinity : 0, ease: 'easeInOut' }}
              />
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}
