import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, CornerDownLeft, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { NAV } from './Navbar';

/** Actions beyond plain navigation: the things experienced users want in two keystrokes. */
const ACTIONS = [
  { label: 'Start a quick quiz', hint: '5 questions · instant feedback', to: '/test?mode=quiz', keywords: 'quiz fast short' },
  { label: 'Start a skill test', hint: '10 questions · results at the end', to: '/test?mode=test', keywords: 'test assess' },
  { label: 'Start an exam', hint: 'full length · no feedback until the end', to: '/test?mode=exam', keywords: 'exam long' },
  { label: 'Start adaptive practice', hint: 'follows your answers', to: '/test?mode=adaptive', keywords: 'adaptive difficulty' },
  { label: 'Review what I missed', hint: 'spaced repetition', to: '/test?mode=review', keywords: 'review spaced repeat' },
  { label: 'Account', hint: 'profile, download your data, delete account', to: '/account', keywords: 'account settings profile export delete data privacy' },
];

/** Subsequence match with a score: consecutive and word-start hits rank higher. */
export function fuzzyScore(query, text) {
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  const t = text.toLowerCase();
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    streak = found === ti ? streak + 1 : 0;
    score += 1 + streak * 2 + (found === 0 || t[found - 1] === ' ' ? 3 : 0);
    ti = found + 1;
  }
  return score;
}

export default function CommandPalette() {
  const { status, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const returnFocus = useRef(null);

  const entries = useMemo(
    () => [
      ...ACTIONS.map((a) => ({ ...a, group: 'Do' })),
      ...NAV.flatMap(({ group, items }) => items.map((i) => ({ label: i.label, to: i.to, group: `Go · ${group}`, keywords: group }))),
      { label: 'Sign out', group: 'Account', run: logout, keywords: 'log out exit' },
    ],
    [logout]
  );

  const results = useMemo(
    () =>
      entries
        .map((e) => ({ e, s: fuzzyScore(query, `${e.label} ${e.keywords || ''}`) }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((r) => r.e)
        .slice(0, 9),
    [entries, query]
  );

  useEffect(() => {
    if (status !== 'authenticated') return undefined;
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('palette:open', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('palette:open', onOpen);
    };
  }, [status]);

  useEffect(() => {
    if (open) {
      returnFocus.current = document.activeElement;
      setQuery('');
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      returnFocus.current?.focus?.();
    }
  }, [open]);

  useEffect(() => setActive(0), [query]);

  const choose = (entry) => {
    setOpen(false);
    if (entry.run) entry.run();
    else navigate(entry.to);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') setOpen(false);
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      choose(results[active]);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/50 px-4 pt-[14vh] backdrop-blur-[3px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Jump to"
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-white/10 bg-ink-900/95 shadow-[0_40px_120px_-20px_rgba(0,0,0,0.9),0_0_0_1px_rgba(191,206,99,0.06)]"
            initial={{ opacity: 0, scale: 0.96, y: -8, filter: 'blur(8px)' }}
            animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
            transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
          >
            <div className="flex items-center gap-3 border-b hairline px-4">
              <Search className="h-4 w-4 text-ink-400" aria-hidden="true" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Go anywhere, start anything…"
                className="h-14 flex-1 bg-transparent text-[15px] text-white placeholder:text-ink-500 focus:outline-none"
                role="combobox"
                aria-expanded="true"
                aria-controls="palette-list"
                aria-activedescendant={results[active] ? `palette-${active}` : undefined}
                aria-label="Search pages and actions"
              />
              <span className="kbd">esc</span>
            </div>
            <ul id="palette-list" role="listbox" aria-label="Results" className="max-h-[52vh] overflow-y-auto p-2">
              {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-ink-400">Nothing matches “{query}”.</li>}
              {results.map((r, i) => {
                const header = i === 0 || results[i - 1].group !== r.group ? r.group : null;
                return (
                  <li key={`${r.group}-${r.label}`} role="presentation">
                    {header && <p className="eyebrow px-3 pb-1 pt-3">{header}</p>}
                    <div
                      id={`palette-${i}`}
                      role="option"
                      aria-selected={i === active}
                      tabIndex={-1}
                      onMouseMove={() => setActive(i)}
                      onClick={() => choose(r)}
                      onKeyDown={(e) => e.key === 'Enter' && choose(r)}
                      className={`relative flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm ${i === active ? 'text-white' : 'text-ink-300'}`}
                    >
                      {i === active && (
                        <motion.span
                          layoutId="palette-active"
                          className="absolute inset-0 -z-10 rounded-lg bg-white/[0.07]"
                          transition={{ type: 'spring', stiffness: 600, damping: 45 }}
                        />
                      )}
                      <ArrowRight className={`h-3.5 w-3.5 ${i === active ? 'text-volt-400' : 'text-ink-600'}`} aria-hidden="true" />
                      <span className="flex-1">{r.label}</span>
                      {r.hint && <span className="hidden font-mono text-[11px] text-ink-500 sm:inline">{r.hint}</span>}
                      {i === active && <CornerDownLeft className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center gap-4 border-t hairline px-4 py-2.5 font-mono text-[11px] text-ink-500">
              <span>
                <span className="kbd">↑</span> <span className="kbd">↓</span> move
              </span>
              <span>
                <span className="kbd">↵</span> open
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
