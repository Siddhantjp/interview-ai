/**
 * Motion primitives. Rules (Emil Kowalski, Rauno Freiberg; see docs/DESIGN.md):
 *  - enter with ease-out, never ease-in; most UI motion under 300 ms, only "reveals" go longer
 *  - motion must carry meaning (where something came from, what changed), never decoration alone
 *  - springs for anything the pointer drives, so it can be interrupted and reversed smoothly
 *  - with reduced motion requested, everything renders in its final state immediately
 */
import { useEffect, useRef, useState } from 'react';
import {
  animate,
  motion,
  useAnimationFrame,
  useInView,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  useVelocity,
} from 'motion/react';

export const EASE_OUT = [0.23, 1, 0.32, 1];
export const EASE_IN_OUT = [0.77, 0, 0.175, 1];

/** Fade + rise + de-blur on mount. `delay` in seconds. */
export function Reveal({ as = 'div', delay = 0, y = 12, duration = 0.7, className, children, ...rest }) {
  const reduce = useReducedMotion();
  const M = motion[as] || motion.div;
  return (
    <M
      initial={reduce ? false : { opacity: 0, y, filter: 'blur(8px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ duration, ease: EASE_OUT, delay }}
      className={className}
      {...rest}
    >
      {children}
    </M>
  );
}

/** Reveals each child in turn (a cascade reads as one gesture, not N separate events). */
export function Stagger({ as = 'div', gap = 0.06, delay = 0, className, children, ...rest }) {
  const reduce = useReducedMotion();
  const M = motion[as] || motion.div;
  return (
    <M
      className={className}
      initial={reduce ? false : 'hidden'}
      animate="shown"
      variants={{ hidden: {}, shown: { transition: { staggerChildren: gap, delayChildren: delay } } }}
      {...rest}
    >
      {children}
    </M>
  );
}

/** A child of <Stagger>. */
export function Item({ as = 'div', className, children, y = 14, ...rest }) {
  const M = motion[as] || motion.div;
  return (
    <M
      className={className}
      variants={{
        hidden: { opacity: 0, y, filter: 'blur(6px)' },
        shown: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.6, ease: EASE_OUT } },
      }}
      {...rest}
    >
      {children}
    </M>
  );
}

/**
 * A line of text that arrives word by word, sharpening as it lands. The words stay real text (with real
 * spaces between them), so headings keep their accessible names and copy/paste works.
 */
export function SplitText({ text, as = 'span', className, wordClassName = '', delay = 0, gap = 0.045 }) {
  const reduce = useReducedMotion();
  const Tag = as;
  const words = String(text).split(' ');
  if (reduce) return <Tag className={className}>{text}</Tag>;
  return (
    <Tag className={className}>
      {words.map((w, i) => (
        <span key={`${w}-${i}`}>
          <motion.span
            className={`inline-block ${wordClassName}`}
            initial={{ opacity: 0, y: '0.35em', filter: 'blur(10px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            transition={{ duration: 0.8, ease: EASE_OUT, delay: delay + i * gap }}
          >
            {w}
          </motion.span>
          {i < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </Tag>
  );
}

/**
 * A number that counts up to its value. The final value is rendered first (so it is correct for screen
 * readers, tests and no-JS), then animated from zero once mounted.
 */
export function Counter({ value, duration = 1.4, decimals = 0, className = '' }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const fmt = (n) => Number(n).toFixed(decimals);
  useEffect(() => {
    if (reduce || !ref.current || !Number.isFinite(Number(value))) return undefined;
    const controls = animate(0, Number(value), {
      duration,
      ease: EASE_OUT,
      onUpdate: (v) => {
        if (ref.current) ref.current.textContent = fmt(v);
      },
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reduce, duration]);
  return (
    <span ref={ref} className={`tabular ${className}`}>
      {Number.isFinite(Number(value)) ? fmt(value) : '—'}
    </span>
  );
}

/** Sets --mx/--my on the element so `.spotlight` can light it where the pointer is. */
export function useSpotlight() {
  return {
    onPointerMove: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
      e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
    },
  };
}

/** Leans gently toward the pointer (a few pixels): the control feels like it is reaching for you. */
export function Magnetic({ strength = 0.25, max = 8, className = '', children }) {
  const reduce = useReducedMotion();
  const x = useSpring(useMotionValue(0), { stiffness: 300, damping: 20, mass: 0.4 });
  const y = useSpring(useMotionValue(0), { stiffness: 300, damping: 20, mass: 0.4 });
  if (reduce) return <span className={`inline-flex ${className}`}>{children}</span>;
  const clamp = (v) => Math.max(-max, Math.min(max, v));
  return (
    <motion.span
      className={`inline-flex ${className}`}
      style={{ x, y }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        x.set(clamp((e.clientX - (r.left + r.width / 2)) * strength));
        y.set(clamp((e.clientY - (r.top + r.height / 2)) * strength));
      }}
      onPointerLeave={() => {
        x.set(0);
        y.set(0);
      }}
    >
      {children}
    </motion.span>
  );
}

/* ───────────────────────────── second edition ───────────────────────────── */

/** Parse "Choose how|you'll be *measured.*" → lines of words, `*word*` marking the accent. */
function parseTitle(text) {
  return String(text)
    .split('|')
    .map((line) =>
      line
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => ({ w: w.replace(/^\*|\*$/g, ''), accent: /^\*.*\*$/.test(w) || /^\*/.test(w) || /\*$/.test(w) })),
    );
}

/**
 * The headline voice. Each letter rises out of a mask with a slight rotation, a word at a time, so the
 * statement *assembles* in front of you. The heading's accessible name is the plain text (aria-label);
 * the letters are presentation. `|` breaks a line, `*word*` lights a word in volt.
 */
export function Title({ text, as = 'h1', className = 'display-xl', accentClassName = 'text-volt-400', delay = 0.05, stagger = 0.022 }) {
  const reduce = useReducedMotion();
  const Tag = as;
  const lines = parseTitle(text);
  const plain = lines.map((l) => l.map((x) => x.w).join(' ')).join(' ');
  let n = 0;
  return (
    <Tag className={className} aria-label={plain}>
      {lines.map((words, li) => (
        <span key={li} className="block" aria-hidden="true">
          {words.map(({ w, accent }, wi) => (
            <span key={wi}>
              <span className={`inline-block overflow-hidden pb-[0.08em] align-top ${accent ? accentClassName : ''}`} style={{ marginBottom: '-0.08em' }}>
                {[...w].map((ch, ci) => {
                  const i = n++;
                  return reduce ? (
                    <span key={ci} className="inline-block">
                      {ch}
                    </span>
                  ) : (
                    <motion.span
                      key={ci}
                      className="inline-block will-change-transform"
                      initial={{ y: '105%', rotate: 8, opacity: 0 }}
                      animate={{ y: '0%', rotate: 0, opacity: 1 }}
                      transition={{ duration: 0.9, ease: EASE_OUT, delay: delay + i * stagger }}
                      style={{ transformOrigin: '0% 100%' }}
                    >
                      {ch}
                    </motion.span>
                  );
                })}
              </span>
              {wi < words.length - 1 ? ' ' : ''}
            </span>
          ))}
        </span>
      ))}
    </Tag>
  );
}

const GLYPHS = '!<>-_\\/[]{}—=+*^?#01ABCDEFXYZ';

/**
 * Decodes into place: characters cycle through glyphs and lock left to right, like an instrument
 * settling on a reading. For short labels only. The final text is in the DOM from the first render.
 */
export function Scramble({ text, className = '', delay = 0, duration = 700, as = 'span' }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const Tag = as;
  useEffect(() => {
    const el = ref.current;
    if (reduce || !el) return undefined;
    const target = String(text);
    let raf = 0;
    let start = 0;
    const tick = (t) => {
      if (!start) start = t + delay * 1000;
      const p = Math.max(0, Math.min(1, (t - start) / duration));
      const locked = Math.floor(p * target.length);
      let out = '';
      for (let i = 0; i < target.length; i++) {
        const c = target[i];
        out += i < locked || c === ' ' ? c : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      }
      el.textContent = out;
      if (p < 1) raf = requestAnimationFrame(tick);
      else el.textContent = target;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (el) el.textContent = target;
    };
  }, [text, reduce, delay, duration]);
  return (
    <Tag ref={ref} className={className}>
      {text}
    </Tag>
  );
}

/**
 * A rolling-digit readout (an odometer). Each digit is a strip 0–9 that springs to its value, the
 * high digits first. The value itself is screen-reader text; the strips are presentation.
 */
export function Odometer({ value, className = '', digitClassName = '', delay = 0 }) {
  const reduce = useReducedMotion();
  const ref = useRef(null);
  const inView = useInView(ref, { once: true, margin: '-10% 0px' });
  const str = Number.isFinite(Number(value)) ? String(Math.round(Number(value))) : '—';
  return (
    <span ref={ref} className={`relative inline-flex overflow-hidden tabular ${className}`}>
      <span className="sr-only">{str}</span>
      <span aria-hidden="true" className="inline-flex">
        {[...str].map((ch, i) =>
          /\d/.test(ch) && !reduce ? (
            <span key={i} className={`relative inline-block h-[1em] overflow-hidden leading-none ${digitClassName}`} style={{ width: '0.62em' }}>
              <motion.span
                className="absolute left-0 top-0 flex flex-col"
                initial={{ y: '0em' }}
                animate={{ y: inView ? `-${Number(ch) + 10}em` : '0em' }}
                transition={{ type: 'spring', stiffness: 60, damping: 16, mass: 1, delay: delay + i * 0.12 }}
              >
                {[...'01234567890123456789'].map((d, k) => (
                  <span key={k} className="block h-[1em] leading-none">
                    {d}
                  </span>
                ))}
              </motion.span>
            </span>
          ) : (
            <span key={i} className={`inline-block leading-none ${digitClassName}`}>
              {ch}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

/**
 * A surface that tilts toward the pointer in 3D, with a glare that follows it. Springs, so it can be
 * interrupted at any point and settles naturally.
 */
export function Tilt({ as = 'div', max = 4, glare = true, className = '', children, ...rest }) {
  const reduce = useReducedMotion();
  const rx = useSpring(0, { stiffness: 220, damping: 22 });
  const ry = useSpring(0, { stiffness: 220, damping: 22 });
  const gx = useMotionValue(50);
  const gy = useMotionValue(50);
  const bg = useTransform([gx, gy], ([x, y]) => `radial-gradient(500px circle at ${x}% ${y}%, rgba(246,243,236,0.05), transparent 45%)`);
  const M = motion[as] || motion.div;
  if (reduce) {
    const Tag = as;
    return (
      <Tag className={className} {...rest}>
        {children}
      </Tag>
    );
  }
  return (
    <M
      className={`relative [transform-style:preserve-3d] ${className}`}
      style={{ rotateX: rx, rotateY: ry, transformPerspective: 900 }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width;
        const py = (e.clientY - r.top) / r.height;
        ry.set((px - 0.5) * 2 * max);
        rx.set(-(py - 0.5) * 2 * max);
        gx.set(px * 100);
        gy.set(py * 100);
      }}
      onPointerLeave={() => {
        rx.set(0);
        ry.set(0);
      }}
      {...rest}
    >
      {children}
      {glare && <motion.span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit]" style={{ background: bg }} />}
    </M>
  );
}

/**
 * Prose that lights up word by word as it scrolls through the viewport: reading position made visible.
 * The text is always fully present (only its opacity is scrubbed).
 */
export function ScrollWords({ text, className = '', dim = 0.16 }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.85', 'end 0.45'] });
  const words = String(text).split(' ');
  if (reduce) return <p className={className}>{text}</p>;
  return (
    <p ref={ref} className={className}>
      {words.map((w, i) => (
        <ScrollWord key={i} progress={scrollYProgress} range={[i / words.length, (i + 1) / words.length]} dim={dim}>
          {w}
          {i < words.length - 1 ? ' ' : ''}
        </ScrollWord>
      ))}
    </p>
  );
}
function ScrollWord({ progress, range, dim, children }) {
  const opacity = useTransform(progress, range, [dim, 1]);
  return <motion.span style={{ opacity }}>{children}</motion.span>;
}

/**
 * An endless band of words whose speed and slant follow how fast you scroll. Decorative (aria-hidden).
 */
export function VelocityMarquee({ items, className = '', itemClassName = '', baseSpeed = 40, separator = '·' }) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const { scrollY } = useScroll();
  const vel = useSpring(useVelocity(scrollY), { damping: 50, stiffness: 400 });
  const skew = useTransform(vel, [-2500, 0, 2500], [-4, 0, 4], { clamp: true });
  const factor = useTransform(vel, [-2000, 0, 2000], [-4, 1, 4], { clamp: false });
  const track = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (track.current) setW(track.current.scrollWidth / 2);
  }, [items]);
  useAnimationFrame((_, delta) => {
    if (reduce || !w) return;
    let f = factor.get();
    if (Math.abs(f) < 1) f = f < 0 ? -1 : 1;
    let next = x.get() - (baseSpeed * f * delta) / 1000;
    if (next <= -w) next += w;
    if (next > 0) next -= w;
    x.set(next);
  });
  const row = [...items, ...items];
  return (
    <div className={`overflow-hidden ${className}`} aria-hidden="true">
      <motion.div ref={track} className="flex w-max items-center whitespace-nowrap" style={{ x, skewX: reduce ? 0 : skew }}>
        {row.map((t, i) => (
          <span key={i} className={`flex items-center ${itemClassName}`}>
            {t}
            <span className="mx-[0.5em] text-volt-400/60">{separator}</span>
          </span>
        ))}
      </motion.div>
    </div>
  );
}

/** A hairline that draws itself across when it scrolls into view. */
export function DrawLine({ className = '', delay = 0, vertical = false }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      aria-hidden="true"
      className={`${vertical ? 'w-px' : 'h-px'} bg-white/10 ${className}`}
      style={{ transformOrigin: vertical ? 'top' : 'left' }}
      initial={reduce ? false : vertical ? { scaleY: 0 } : { scaleX: 0 }}
      whileInView={vertical ? { scaleY: 1 } : { scaleX: 1 }}
      viewport={{ once: true }}
      transition={{ duration: 1.2, ease: EASE_IN_OUT, delay }}
    />
  );
}

/** Reveal a block when it scrolls into view (rise + de-blur). */
export function InView({ as = 'div', delay = 0, y = 28, className, children, ...rest }) {
  const reduce = useReducedMotion();
  const M = motion[as] || motion.div;
  return (
    <M
      className={className}
      initial={reduce ? false : { opacity: 0, y, filter: 'blur(8px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, margin: '-8% 0px' }}
      transition={{ duration: 0.9, ease: EASE_OUT, delay }}
      {...rest}
    >
      {children}
    </M>
  );
}

export { motion, useReducedMotion };
