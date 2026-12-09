import { useEffect, useRef, useState } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { AnimatePresence, motion, useMotionValue, useReducedMotion, useScroll, useMotionValueEvent, useSpring, useTransform } from 'motion/react';
import {
  Check,
  Code2,
  Crosshair,
  FileText,
  GitCompare,
  LayoutGrid,
  ListChecks,
  LogOut,
  Menu,
  MessagesSquare,
  Network,
  PenLine,
  ScrollText,
  Search,
  SlidersHorizontal,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSession } from '../context/SessionContext';
import { Logo } from '../ui/instruments';
import { EASE_IN_OUT, EASE_OUT, Scramble } from '../ui/motion';

/**
 * Navigation is the journey, chunked (Miller) into three steps instead of twelve equal links (Hick):
 *   Prepare  → tell us who you are and where you are going (a checklist that fills in: goal-gradient)
 *   Practise → every way to produce evidence
 *   Results  → what the evidence says
 */
export const NAV = [
  {
    group: 'Prepare',
    items: [
      { to: '/', label: 'Resume', end: true, icon: FileText, done: (s) => Boolean(s?.resumeId) },
      { to: '/job', label: 'Target role', icon: Crosshair, done: (s) => Boolean(s?.jdId) },
      { to: '/onboarding', label: 'Calibrate', icon: SlidersHorizontal, done: (s) => Boolean(s?.onboarded) },
    ],
  },
  {
    group: 'Practise',
    items: [
      { to: '/mode', label: 'Practice hub', icon: LayoutGrid },
      { to: '/test', label: 'Skill test', icon: ListChecks },
      { to: '/practice/code', label: 'Code', icon: Code2 },
      { to: '/design', label: 'System design', icon: Network },
      { to: '/interview', label: 'Mock interview', icon: MessagesSquare },
    ],
  },
  {
    group: 'Results',
    items: [
      { to: '/report', label: 'Report', icon: ScrollText },
      { to: '/progress', label: 'Progress', icon: TrendingUp },
      { to: '/compare', label: 'Compare roles', icon: GitCompare },
      { to: '/resume-feedback', label: 'Resume tips', icon: PenLine },
    ],
  },
];

/** Where a path sits in the journey: { group, gi, label } (used by the header and the route curtain). */
export function locate(pathname) {
  let best = null;
  NAV.forEach(({ group, items }, gi) =>
    items.forEach((it) => {
      const hit = it.to === '/' ? pathname === '/' : pathname === it.to || pathname.startsWith(`${it.to}/`);
      if (hit && (!best || it.to.length > best.to.length)) best = { group, gi, label: it.label, to: it.to };
    }),
  );
  return best;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export const openPalette = () => window.dispatchEvent(new window.CustomEvent('palette:open'));

/* ───────────────────────────── the dock ───────────────────────────── */

/**
 * The dock magnifies toward the pointer (each icon's size follows its distance from it, on a spring),
 * like a lens passing over the row. The label rises above the icon you are on.
 */
function DockItem({ item, mouseX, session }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const [hover, setHover] = useState(false);
  const distance = useTransform(mouseX, (v) => {
    const r = ref.current?.getBoundingClientRect();
    return r ? v - (r.left + r.width / 2) : 9999;
  });
  const sizeT = useTransform(distance, [-140, 0, 140], [42, reduce ? 42 : 54, 42], { clamp: true });
  const size = useSpring(sizeT, { stiffness: 420, damping: 28, mass: 0.2 });
  const iconT = useTransform(distance, [-140, 0, 140], [17, reduce ? 17 : 26, 17], { clamp: true });
  const icon = useSpring(iconT, { stiffness: 420, damping: 28, mass: 0.2 });
  const done = item.done?.(session);
  const Icon = item.icon;
  return (
    <NavLink
      to={item.to}
      end={item.end}
      aria-label={item.label}
      className="group relative block outline-none"
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
    >
      {({ isActive }) => (
        <motion.span
          ref={ref}
          style={{ width: size, height: size }}
          className={`relative grid place-items-center rounded-[14px] transition-colors duration-200 group-focus-visible:ring-2 group-focus-visible:ring-volt-400 ${
            isActive ? 'bg-volt-400 text-ink-950' : 'bg-white/[0.05] text-ink-200 hover:bg-white/[0.1] hover:text-white'
          }`}
        >
          <motion.span style={{ width: icon, height: icon }} className="grid place-items-center">
            <Icon className="h-full w-full" strokeWidth={1.75} aria-hidden="true" />
          </motion.span>
          {item.done && (
            <span
              className={`absolute -right-0.5 -top-0.5 grid h-3.5 w-3.5 place-items-center rounded-full border-2 border-ink-900 ${done ? 'bg-volt-400 text-ink-950' : 'bg-ink-600'}`}
              aria-hidden="true"
            >
              {done && <Check className="h-2 w-2" strokeWidth={4} />}
            </span>
          )}
          {done && <span className="sr-only">(done)</span>}
          <AnimatePresence>
            {hover && (
              <motion.span
                initial={{ opacity: 0, y: 6, scale: 0.9, x: '-50%' }}
                animate={{ opacity: 1, y: 0, scale: 1, x: '-50%' }}
                exit={{ opacity: 0, y: 4, scale: 0.95, x: '-50%' }}
                transition={{ duration: 0.18, ease: EASE_OUT }}
                className="pointer-events-none absolute -top-10 left-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-ink-900 px-2.5 py-1 font-mono text-[10px] uppercase tracking-eyebrow text-ink-100"
                aria-hidden="true"
              >
                {item.label}
              </motion.span>
            )}
          </AnimatePresence>
        </motion.span>
      )}
    </NavLink>
  );
}

function Dock({ session }) {
  const mouseX = useMotionValue(Infinity);
  return (
    <motion.nav
      aria-label="Main"
      initial={{ y: 120, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 26, delay: 0.3 }}
      className="fixed bottom-5 left-0 right-0 z-50 mx-auto hidden w-fit md:block"
    >
      <div
        onPointerMove={(e) => mouseX.set(e.clientX)}
        onPointerLeave={() => mouseX.set(Infinity)}
        className="flex h-[62px] items-end gap-2 rounded-[22px] border border-white/10 bg-ink-950/70 px-2.5 pb-[9px] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
      >
        {NAV.map(({ group, items }, gi) => (
          <div key={group} className="flex items-end gap-2">
            {gi > 0 && <span className="mx-1 mb-1 h-8 w-px self-end bg-white/10" aria-hidden="true" />}
            {items.map((it) => (
              <DockItem key={it.to} item={it} mouseX={mouseX} session={session} />
            ))}
          </div>
        ))}
        <span className="mx-1 mb-1 h-8 w-px self-end bg-white/10" aria-hidden="true" />
        <button
          onClick={openPalette}
          aria-label="Jump to a page"
          className="grid h-[42px] w-[42px] place-items-center rounded-[14px] border border-dashed border-white/15 text-ink-300 transition-colors hover:border-volt-400/60 hover:text-volt-400"
        >
          <Search className="h-[17px] w-[17px]" strokeWidth={1.75} />
        </button>
      </div>
    </motion.nav>
  );
}

/* ───────────────────────────── phone ───────────────────────────── */

const PHONE_DOCK = ['/mode', '/test', '/interview', '/report'];

function PhoneDock({ onMenu }) {
  const items = NAV.flatMap((g) => g.items).filter((i) => PHONE_DOCK.includes(i.to));
  return (
    <nav aria-label="Quick" className="fixed inset-x-3 bottom-3 z-50 md:hidden">
      <div className="flex items-center justify-between rounded-[20px] border border-white/10 bg-ink-950/80 p-1.5 backdrop-blur-2xl">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <NavLink
              key={it.to}
              to={it.to}
              aria-label={it.label}
              className={({ isActive }) => `grid h-11 flex-1 place-items-center rounded-[14px] ${isActive ? 'bg-volt-400 text-ink-950' : 'text-ink-300'}`}
            >
              <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            </NavLink>
          );
        })}
        <button onClick={onMenu} aria-label="Open menu" className="grid h-11 flex-1 place-items-center rounded-[14px] text-ink-300">
          <Menu className="h-5 w-5" strokeWidth={1.75} />
        </button>
      </div>
    </nav>
  );
}

/** The full menu: the journey as giant type, each line rising into place. */
function FullMenu({ session, onClose, user, logout }) {
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      className="fixed inset-0 z-[70] overflow-y-auto bg-ink-950"
      initial={{ clipPath: 'circle(0% at 92% 96%)' }}
      animate={{ clipPath: 'circle(150% at 92% 96%)' }}
      exit={{ clipPath: 'circle(0% at 92% 96%)' }}
      transition={{ duration: 0.7, ease: EASE_IN_OUT }}
    >
      <div className="flex items-center justify-between px-5 py-4">
        <Logo />
        <button onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full border border-white/15 text-ink-100" aria-label="Close menu">
          <X className="h-5 w-5" />
        </button>
      </div>
      <nav aria-label="Sections" className="px-5 pb-10 pt-4">
        {NAV.map(({ group, items }, gi) => (
          <div key={group} className="mb-8">
            <p className="label mb-3">
              <span className="text-volt-400">(0{gi + 1})</span> {group}
            </p>
            <ul>
              {items.map((it, i) => (
                <li key={it.to} className="overflow-hidden">
                  <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.25 + gi * 0.08 + i * 0.04 }}>
                    <NavLink
                      to={it.to}
                      end={it.end}
                      onClick={onClose}
                      className={({ isActive }) => `flex items-center gap-3 py-1 font-display text-[34px] font-semibold leading-tight tracking-tight ${isActive ? 'text-volt-400' : 'text-white'}`}
                    >
                      {it.label}
                      {it.done?.(session) && <Check className="h-5 w-5 text-volt-400" aria-label="done" />}
                    </NavLink>
                  </motion.div>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="flex items-center justify-between border-t hairline pt-5">
          <Link to="/account" onClick={onClose} className="link-draw truncate text-sm text-ink-300 hover:text-white">
            Account · {user?.name || user?.email}
          </Link>
          <button onClick={logout} className="btn-ghost">
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      </nav>
    </motion.div>
  );
}

/* ───────────────────────────── the header ───────────────────────────── */

/** A slim bar that steps out of the way while you read (hides on scroll down, returns on scroll up). */
function Header({ user, logout, onMenu }) {
  const { pathname } = useLocation();
  const here = locate(pathname);
  const { scrollY } = useScroll();
  const [hidden, setHidden] = useState(false);
  const [solid, setSolid] = useState(false);
  useMotionValueEvent(scrollY, 'change', (v) => {
    const prev = scrollY.getPrevious() ?? 0;
    setHidden(v > prev && v > 160);
    setSolid(v > 12);
  });
  const initial = (user?.name || user?.email || '?').trim()[0]?.toUpperCase();
  return (
    <motion.header
      animate={{ y: hidden ? -90 : 0 }}
      transition={{ duration: 0.35, ease: EASE_OUT }}
      className={`fixed inset-x-0 top-0 z-50 transition-[background-color,border-color] duration-300 ${solid ? 'border-b border-white/[0.06] bg-ink-950/75 backdrop-blur-xl' : 'border-b border-transparent'}`}
    >
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-4 px-[var(--gutter)]">
        <Link to="/mode" aria-label="InterviewAI home" className="shrink-0">
          <Logo />
        </Link>
        {here && (
          <p className="label hidden min-w-0 flex-1 items-center gap-2 truncate md:flex" aria-hidden="true">
            <span className="text-ink-500">/</span>
            <Scramble key={here.group} text={`0${here.gi + 1} ${here.group}`} />
            <span className="text-ink-500">/</span>
            <Scramble key={here.label} text={here.label} className="text-ink-100" delay={0.08} />
          </p>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={openPalette}
            className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] py-1.5 pl-3 pr-1.5 text-[13px] text-ink-300 transition-colors hover:border-white/20 hover:text-white sm:flex"
          >
            Jump to
            <span className="kbd">{isMac ? '⌘' : 'Ctrl'}</span>
            <span className="kbd -ml-1">K</span>
          </button>
          <Link to="/account" title={user?.email} className="ml-2 flex items-center gap-2 rounded-full p-0.5 text-ink-300 transition-colors hover:text-white lg:pr-2">
            <span className="sr-only">Account: </span>
            <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-volt-400 font-display text-sm font-semibold text-ink-950">{initial}</span>
            <span className="hidden max-w-[160px] truncate text-[13px] lg:inline">{user?.name || user?.email}</span>
          </Link>
          <button onClick={logout} className="grid h-9 w-9 place-items-center rounded-full text-ink-300 transition-colors hover:bg-white/5 hover:text-white" aria-label="Sign out">
            <LogOut className="h-4 w-4" />
          </button>
          <button onClick={onMenu} className="grid h-9 w-9 place-items-center rounded-full text-ink-300 hover:bg-white/5 hover:text-white md:hidden" aria-label="Open full menu">
            <Menu className="h-[18px] w-[18px]" />
          </button>
        </div>
      </div>
    </motion.header>
  );
}

export default function Navbar() {
  const { user, status, logout } = useAuth();
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);

  if (status !== 'authenticated') return null;

  return (
    <>
      <Header user={user} logout={logout} onMenu={() => setOpen(true)} />
      <Dock session={session} />
      <PhoneDock onMenu={() => setOpen(true)} />
      <AnimatePresence>{open && <FullMenu session={session} user={user} logout={logout} onClose={() => setOpen(false)} />}</AnimatePresence>
    </>
  );
}
