/**
 * Effects: the moments that make the instrument feel alive. Every one of them is decorative
 * (aria-hidden, pointer-events: none), pauses when off screen, and is skipped entirely when the OS asks
 * for reduced motion or the device cannot draw it.
 */
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT } from './motion';

const isTestEnv = () => typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '');

/** A ref whose .current.visible tracks whether the element is on screen (no re-renders). */
function useVisible(ref) {
  const live = useRef({ visible: true });
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.IntersectionObserver) return undefined;
    const io = new window.IntersectionObserver(([e]) => (live.current.visible = e.isIntersecting), { rootMargin: '80px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return live;
}

/* ───────────────────────────── DotField ───────────────────────────── */

/**
 * A quiet, static dot grid: texture for a stage, never a light show. (It replaced a WebGL noise field
 * that was too loud, and that some GPUs drew as a white wash.)
 */
export function DotField({ className = '', cell = 12 }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none h-full w-full ${className}`}
      style={{ backgroundImage: 'radial-gradient(rgba(246,243,236,0.10) 1px, transparent 1.3px)', backgroundSize: `${cell * 2}px ${cell * 2}px` }}
    />
  );
}

/* ───────────────────────────── ParticleText (canvas 2D) ───────────────────────────── */

/**
 * Words made of particles. Each particle springs to a point sampled from the rendered glyphs; when the
 * word changes they stream to the next one, and the pointer pushes them aside like a hand through sand.
 * `words` cycles every `interval` ms (one word = it simply assembles and stays).
 */
export function ParticleText({ words, interval = 2800, className = '', color = '#BFCE63', accent = '#F6F3EC', weight = 600, step = 4, align = 'left' }) {
  const canvas = useRef(null);
  const reduce = useReducedMotion();
  const live = useVisible(canvas);
  const key = (Array.isArray(words) ? words : [words]).join('|');

  useEffect(() => {
    const el = canvas.current;
    if (!el || isTestEnv()) return undefined;
    const ctx = el.getContext('2d');
    if (!ctx) return undefined;
    const list = key.split('|');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = 0;
    let H = 0;
    let parts = [];
    let targets = [];
    let wi = 0;
    let timer = 0;
    let raf = 0;
    let dead = false;
    const mouse = { x: -9999, y: -9999 };

    const sample = (word) => {
      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const o = off.getContext('2d');
      let size = H * 0.82;
      o.font = `${weight} ${size}px "Clash Display", Satoshi, sans-serif`;
      const w = o.measureText(word).width;
      if (w > W * 0.98) size *= (W * 0.98) / w;
      o.font = `${weight} ${size}px "Clash Display", Satoshi, sans-serif`;
      o.textBaseline = 'middle';
      o.fillStyle = '#fff';
      const tw = o.measureText(word).width;
      const x = align === 'center' ? (W - tw) / 2 : 0;
      o.fillText(word, x, H / 2 + size * 0.04);
      const data = o.getImageData(0, 0, W, H).data;
      const pts = [];
      const s = Math.max(2, Math.round(step * dpr));
      for (let y = 0; y < H; y += s) for (let xx = 0; xx < W; xx += s) if (data[(y * W + xx) * 4 + 3] > 140) pts.push([xx, y]);
      for (let i = pts.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pts[i], pts[j]] = [pts[j], pts[i]];
      }
      return pts;
    };

    const assign = () => {
      if (!targets.length) return;
      while (parts.length < targets.length) {
        parts.push({ x: Math.random() * W, y: H + Math.random() * H * 0.5, vx: 0, vy: 0, tx: 0, ty: 0, hot: Math.random() < 0.07 });
      }
      parts.forEach((p, i) => {
        const t = targets[i % targets.length];
        p.tx = t[0];
        p.ty = t[1];
        p.ghost = i >= targets.length;
      });
    };

    const build = () => {
      const r = el.getBoundingClientRect();
      W = Math.max(1, Math.round(r.width * dpr));
      H = Math.max(1, Math.round(r.height * dpr));
      el.width = W;
      el.height = H;
      targets = sample(list[wi % list.length]);
      if (reduce) parts = targets.map(([x, y]) => ({ x, y, vx: 0, vy: 0, tx: x, ty: y, hot: false }));
      assign();
    };

    const next = () => {
      if (dead || list.length < 2) return;
      wi += 1;
      targets = sample(list[wi % list.length]);
      // a little burst outward first, so the change reads as one gesture
      parts.forEach((p) => {
        p.vx += (Math.random() - 0.5) * 18 * dpr;
        p.vy += (Math.random() - 0.5) * 18 * dpr;
      });
      assign();
      timer = window.setTimeout(next, interval);
    };

    const size = Math.max(1.4, step * 0.46) * dpr;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!live.current.visible || document.hidden) return;
      ctx.clearRect(0, 0, W, H);
      const R = 90 * dpr;
      for (const p of parts) {
        const dx = p.x - mouse.x;
        const dy = p.y - mouse.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = ((R - d) / R) * 7 * dpr;
          p.vx += (dx / d) * f;
          p.vy += (dy / d) * f;
        }
        p.vx = p.vx * 0.84 + (p.tx - p.x) * 0.038;
        p.vy = p.vy * 0.84 + (p.ty - p.y) * 0.038;
        p.x += p.vx;
        p.y += p.vy;
        const speed = Math.abs(p.vx) + Math.abs(p.vy);
        ctx.globalAlpha = p.ghost ? 0.15 : Math.min(1, 0.82 + speed * 0.04);
        ctx.fillStyle = p.hot || speed > 6 * dpr ? accent : color;
        ctx.fillRect(p.x, p.y, size, size);
      }
      ctx.globalAlpha = 1;
    };

    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      mouse.x = (e.clientX - r.left) * dpr;
      mouse.y = (e.clientY - r.top) * dpr;
    };
    const onLeave = () => {
      mouse.x = -9999;
      mouse.y = -9999;
    };

    const start = () => {
      if (dead) return;
      build();
      if (reduce) {
        frame();
        cancelAnimationFrame(raf);
        return;
      }
      raf = requestAnimationFrame(frame);
      if (list.length > 1) timer = window.setTimeout(next, interval);
    };
    (document.fonts?.ready || Promise.resolve()).then(start);
    const ro = window.ResizeObserver ? new window.ResizeObserver(() => W && build()) : null;
    ro?.observe(el);
    window.addEventListener('pointermove', onMove);
    document.addEventListener('pointerleave', onLeave);
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      ro?.disconnect();
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
    };
  }, [key, interval, color, accent, weight, step, align, reduce, live]);

  return <canvas ref={canvas} aria-hidden="true" className={`block h-full w-full ${className}`} />;
}

/* ───────────────────────────── Pointer fill ───────────────────────────── */

/**
 * Buttons fill from where the pointer entered and drain toward where it left: --bx/--by are set on the
 * `.btn` under the pointer. One listener for the whole app.
 */
export function usePointerFill() {
  useEffect(() => {
    const set = (e) => {
      const t = e.target instanceof window.Element ? e.target.closest('.btn') : null;
      if (!t) return;
      const r = t.getBoundingClientRect();
      t.style.setProperty('--bx', `${e.clientX - r.left}px`);
      t.style.setProperty('--by', `${e.clientY - r.top}px`);
    };
    window.addEventListener('pointerover', set);
    window.addEventListener('pointerout', set);
    return () => {
      window.removeEventListener('pointerover', set);
      window.removeEventListener('pointerout', set);
    };
  }, []);
}

/* ───────────────────────────── RouteCurtain ───────────────────────────── */

/**
 * Between screens: a quiet ink veil lifts off the new page while a hairline runs across the top.
 * It never delays the new page (it is already rendered underneath) and never blocks a click.
 */
export function RouteCurtain({ routeKey }) {
  const reduce = useReducedMotion();
  const first = useRef(true);
  const [run, setRun] = useState(null);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduce || isTestEnv()) return;
    setRun(`${routeKey}-${Date.now()}`);
  }, [routeKey, reduce]);

  return (
    <AnimatePresence>
      {run && (
        <motion.div key={run} aria-hidden="true" className="pointer-events-none fixed inset-0 z-[80]" initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.15 } }}>
          <motion.div className="absolute inset-0 bg-ink-950" initial={{ opacity: 0.85 }} animate={{ opacity: 0 }} transition={{ duration: 0.45, ease: EASE_OUT }} />
          <motion.div
            className="absolute inset-x-0 top-0 h-px origin-left bg-volt-400/70"
            initial={{ scaleX: 0, opacity: 1 }}
            animate={{ scaleX: 1, opacity: 0 }}
            transition={{ scaleX: { duration: 0.5, ease: EASE_OUT }, opacity: { duration: 0.25, delay: 0.4 } }}
            onAnimationComplete={() => setRun(null)}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ───────────────────────────── Ambient ───────────────────────────── */

/** Two slow-drifting light sources and the column grid the layout is built on. */
export function Ambient({ grid = true }) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
      <div
        className="absolute right-[-22vw] top-[-34vh] h-[85vh] w-[75vw] animate-drift-a rounded-full opacity-[0.045]"
        style={{ background: 'radial-gradient(closest-side, #BFCE63, transparent)' }}
      />
      <div
        className="absolute bottom-[-40vh] left-[-28vw] h-[85vh] w-[70vw] animate-drift-b rounded-full opacity-[0.035]"
        style={{ background: 'radial-gradient(closest-side, #6A80EE, transparent)' }}
      />
      {grid && (
        <div className="absolute inset-0 mx-auto hidden max-w-[1440px] grid-cols-12 px-[var(--gutter)] lg:grid">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className={`border-l border-white/[0.028] ${i === 11 ? 'border-r' : ''}`} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Shake on a "no" (a wrong answer, a refused action): small, quick, and only once. */
export const shake = { x: [0, -6, 5, -3, 0], transition: { duration: 0.42, ease: EASE_OUT } };

/** A shockwave ring that bursts from a point (place inside a relatively positioned box). */
export function Burst({ color = '#BFCE63', className = '' }) {
  const reduce = useReducedMotion();
  if (reduce) return null;
  return (
    <span aria-hidden="true" className={`pointer-events-none absolute inset-0 ${className}`}>
      {[0, 1].map((i) => (
        <motion.span
          key={i}
          className="absolute inset-0 rounded-[inherit] border-2"
          style={{ borderColor: color }}
          initial={{ opacity: 0.9, scale: 1 }}
          animate={{ opacity: 0, scale: 1.18 + i * 0.12 }}
          transition={{ duration: 0.8, ease: EASE_OUT, delay: i * 0.12 }}
        />
      ))}
    </span>
  );
}
