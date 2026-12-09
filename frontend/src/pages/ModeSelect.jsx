import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform, useVelocity } from 'motion/react';
import { ArrowUpRight, Lock } from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { getModes, getReviewSummary } from '../api/testApi';
import { listJobDescriptions } from '../api/jobDescriptionApi';
import PrepareBanner from '../components/PrepareBanner';
import { EASE_OUT, InView, useReducedMotion } from '../ui/motion';
import { Page, Section, Spinner, ErrorNote } from '../ui/page';
import {
  AdaptiveMechanic,
  CodeMechanic,
  DesignMechanic,
  InterviewMechanic,
  QuizMechanic,
  ReviewMechanic,
  SealedMechanic,
} from '../ui/mechanics';

/** How each mode works, in one mono line of rules (what you get, never how long it takes: nothing is timed). */
const RULES = {
  quiz: 'instant feedback',
  test: 'verdict at the end',
  exam: 'sealed until you finish',
  adaptive: 'difficulty follows you',
  review: 'spaced repetition',
};

const MECHANIC = {
  quiz: (a) => <QuizMechanic active={a} />,
  test: (a) => <SealedMechanic active={a} count={10} />,
  exam: (a) => <SealedMechanic active={a} count={15} sealed />,
  adaptive: (a) => <AdaptiveMechanic active={a} />,
  review: (a) => <ReviewMechanic active={a} />,
};

/** The recommended assessment always comes first. */
const ORDER = ['test', 'quiz', 'adaptive', 'exam', 'review'];

const EXTRA = [
  {
    id: 'code',
    label: 'Code Practice',
    to: '/practice/code',
    meta: 'python · sql · hidden tests',
    description: 'Write Python and SQL that is run against hidden tests. A first pass counts as evidence in your knowledge graph.',
    mechanic: (a) => <CodeMechanic active={a} />,
  },
  {
    id: 'design',
    label: 'System Design Round',
    to: '/design',
    meta: 'requirements · diagram · rubric',
    description: 'Design a system with requirements, estimates and an architecture diagram, then get a rubric-based review.',
    mechanic: (a) => <DesignMechanic active={a} />,
  },
  {
    id: 'interview',
    label: 'Mock Interview',
    to: '/interview',
    meta: 'panel of three · conversational',
    description: 'A conversational interview with a panel of AI interviewers, tailored to your target role.',
    mechanic: (a) => <InterviewMechanic active={a} />,
  },
];

/**
 * One mode = one row of an index. Hovering lifts the row with a faint wash from the side the pointer came
 * in, and the floating preview (below) shows how the mode works.
 */
function ModeRow({ index, title, meta, description, onStart, disabled, disabledReason, recommended, reason, onHover, mechanic }) {
  const [from, setFrom] = useState('bottom');
  const note = disabled ? disabledReason : reason;
  return (
    <InView y={20} delay={Math.min(index, 6) * 0.04}>
      <button
        type="button"
        onClick={onStart}
        disabled={disabled}
        data-cursor={disabled ? undefined : 'Start'}
        onPointerEnter={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setFrom(e.clientY < r.top + r.height / 2 ? 'top' : 'bottom');
          onHover(index);
        }}
        onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(index)}
        onBlur={() => onHover(null)}
        className="group relative grid w-full grid-cols-12 items-center gap-x-4 gap-y-3 overflow-hidden border-b hairline py-6 text-left transition-colors duration-300 disabled:cursor-not-allowed lg:py-7"
      >
        {/* the flood */}
        <span
          aria-hidden="true"
          className={`absolute inset-0 -z-0 scale-y-0 bg-white/[0.035] transition-transform duration-500 ease-out group-hover:scale-y-100 group-focus-visible:scale-y-100 group-disabled:hidden ${
            from === 'top' ? 'origin-top' : 'origin-bottom'
          }`}
        />
        <span className="relative col-span-2 flex items-center gap-3 pl-1 sm:col-span-1">
          <span className="kbd transition-colors duration-300 group-hover:border-volt-400/50 group-hover:text-volt-300" title={`Press ${index}`}>
            {index}
          </span>
        </span>
        <span className="relative col-span-10 min-w-0 sm:col-span-7 lg:col-span-6">
          <span className="flex flex-wrap items-center gap-3">
            <h3
              className={`font-display text-[clamp(2rem,4.6vw,4.4rem)] font-semibold leading-[0.95] tracking-[-0.028em] transition-[color,transform] duration-500 ease-out group-hover:translate-x-2 ${
                disabled ? 'text-ink-500' : 'text-white'
              }`}
            >
              {title}
            </h3>
            {recommended && (
              <span className="rounded-full bg-volt-400 px-2.5 py-1 font-mono text-[9.5px] font-medium uppercase tracking-eyebrow text-ink-950 ring-1 ring-ink-950/0 transition">
                Recommended
              </span>
            )}
          </span>
          <span className="mt-3 block max-w-xl text-[14px] leading-relaxed text-ink-400 transition-colors duration-300 md:hidden">{description}</span>
          <span className="mt-4 block h-16 md:hidden">{mechanic(true)}</span>
        </span>
        <span className="relative col-span-12 hidden sm:col-span-3 sm:block lg:col-span-4">
          <span className="block font-mono text-[11px] uppercase tracking-[0.06em] text-ink-300 transition-colors duration-300 group-hover:text-ink-200">{meta}</span>
          {note && (
            <span className={`mt-2 block font-mono text-[11px] transition-colors duration-300 ${recommended ? 'text-volt-300' : 'text-ink-400'}`}>
              → {note}
            </span>
          )}
        </span>
        <span className="relative col-span-12 hidden justify-end pr-1 sm:col-span-1 sm:flex">
          {disabled ? (
            <Lock className="h-5 w-5 text-ink-500" aria-hidden="true" />
          ) : (
            <span className="grid h-12 w-12 place-items-center rounded-full border border-white/15 transition-all duration-500 ease-out group-hover:-rotate-45 group-hover:border-volt-400 group-hover:bg-volt-400">
              <ArrowUpRight className="h-5 w-5 text-ink-200 transition-colors group-hover:text-ink-950" aria-hidden="true" />
            </span>
          )}
        </span>
        {note && <span className="relative col-span-12 font-mono text-[11px] text-ink-400 sm:hidden">→ {note}</span>}
      </button>
    </InView>
  );
}

/**
 * The preview that follows the pointer: a card showing the hovered mode's mechanism, tilting in the
 * direction of travel (its rotation follows the pointer's velocity) — the list stays text, the motion
 * travels with you.
 */
function HoverPreview({ card, x, y }) {
  const vx = useVelocity(x);
  const rotate = useSpring(useTransform(vx, [-2000, 0, 2000], [-4, 0, 4], { clamp: true }), { stiffness: 200, damping: 20 });
  const sx = useSpring(x, { stiffness: 260, damping: 28, mass: 0.6 });
  const sy = useSpring(y, { stiffness: 260, damping: 28, mass: 0.6 });
  return (
    <motion.div aria-hidden="true" className="pointer-events-none fixed left-0 top-0 z-40 hidden md:block" style={{ x: sx, y: sy, rotate }}>
      <AnimatePresence>
        {card && (
          <motion.div
            key={card.id}
            initial={{ opacity: 0, scale: 0.6, clipPath: 'inset(50% 50% 50% 50% round 24px)' }}
            animate={{ opacity: 1, scale: 1, clipPath: 'inset(0% 0% 0% 0% round 24px)' }}
            exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.15 } }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
            className="ml-8 mt-6 w-[320px] rounded-3xl border border-white/10 bg-ink-900/95 p-5 shadow-[0_40px_100px_-20px_rgba(0,0,0,0.9)] backdrop-blur-xl"
          >
            <p className="label mb-4 text-volt-400">{card.meta}</p>
            <div className="h-20">{card.mechanic(true)}</div>
            <p className="mt-4 text-[13px] leading-relaxed text-ink-300">{card.description}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

export default function ModeSelect() {
  const navigate = useNavigate();
  const { session } = useSession();
  const reduce = useReducedMotion();
  const [modes, setModes] = useState(null);
  const [review, setReview] = useState(null);
  const [role, setRole] = useState(null);
  const [error, setError] = useState(null);
  const [hovered, setHovered] = useState(null);
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const listRef = useRef(null);
  const missingJd = !session?.jdId;

  useEffect(() => {
    let cancelled = false;
    Promise.all([getModes(), getReviewSummary().catch(() => null)])
      .then(([m, r]) => {
        if (cancelled) return;
        setModes(m);
        setReview(r);
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!session?.jdId) return undefined;
    let cancelled = false;
    Promise.resolve(listJobDescriptions?.())
      .then((jds) => {
        const jd = (jds || []).find((j) => j.id === session.jdId);
        if (!cancelled && jd) setRole([jd.role_title, jd.company].filter(Boolean).join(' · '));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session?.jdId]);

  const due = review?.due ?? 0;
  // The single most useful next step: memories that are due fade fastest, so review wins when anything is due.
  const recommendedId = due > 0 ? 'review' : 'test';

  const cards = useMemo(() => {
    if (!modes) return [];
    const byId = Object.fromEntries(modes.map((m) => [m.id, m]));
    const ids = [...ORDER.filter((id) => byId[id]), ...modes.map((m) => m.id).filter((id) => !ORDER.includes(id))];
    const firstId = byId[recommendedId] ? recommendedId : ids[0];
    const sorted = [firstId, ...ids.filter((id) => id !== firstId)];
    const assessments = sorted.map((id) => {
      const m = byId[id];
      const count = m.id === 'adaptive' ? `up to ${m.count.default}` : `${m.count.default} questions`;
      const reviewEmpty = m.id === 'review' && due === 0;
      return {
        id: m.id,
        title: m.label,
        meta: `${count} · ${RULES[m.id] || m.feedback}`,
        description: m.description,
        mechanic: MECHANIC[m.id] || (() => null),
        to: `/test?mode=${m.id}`,
        disabled: missingJd || reviewEmpty,
        disabledReason: missingJd
          ? 'add a target role first'
          : review?.next_due_at
            ? `nothing due · next review ${new Date(review.next_due_at).toLocaleDateString()}`
            : 'nothing due yet: missed questions return here',
        recommended: m.id === recommendedId && !missingJd,
        reason: m.id === 'review' && due > 0 ? `${due} due now: recall is weakest right before you forget` : m.id === recommendedId ? 'start here: it gives the graph the most evidence' : null,
      };
    });
    return [...assessments, ...EXTRA.map((x) => ({ ...x, title: x.label }))];
  }, [modes, review, due, missingJd, recommendedId]);

  // Power users: number keys start a mode. The listener reads the cards through a ref updated in the same commit
  // that renders them, so a key pressed the moment the list appears is never handled against a stale (empty) list.
  const cardsRef = useRef(cards);
  useLayoutEffect(() => {
    cardsRef.current = cards;
  }, [cards]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || /input|textarea|select/i.test(e.target?.tagName || '') || e.target?.isContentEditable) return;
      const n = Number(e.key);
      const card = Number.isInteger(n) && n >= 1 ? cardsRef.current[n - 1] : null;
      if (card && !card.disabled) navigate(card.to);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const split = cards.length - EXTRA.length;
  const hoveredCard = hovered ? cards[hovered - 1] : null;

  return (
    <Page
      index="02"
      section="Practise"
      title="Choose how|you'll be *measured.*"
      lede="Your knowledge graph picks every question, so each mode probes what your target role needs and your evidence hasn't proven yet."
      aside={
        <div className="border-l-2 border-volt-400 pl-5">
          <p className="label">Measuring for</p>
          <p className="display-sm mt-2">{role || (missingJd ? 'No target role yet' : 'Your target role')}</p>
        </div>
      }
    >
      {missingJd && (
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-gold-400/25 bg-gold-500/10 p-5 text-sm text-gold-200">
          <span>Add a job description first so we know what to assess.</span>
          <button className="btn-ghost" onClick={() => navigate('/job')}>
            Go to job description
          </button>
        </div>
      )}
      {!missingJd && (
        <div className="mb-8">
          <PrepareBanner jdId={session.jdId} />
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
      {!modes && !error && <Spinner label="Loading modes" />}

      {modes && (
        <div
          ref={listRef}
          onPointerMove={(e) => {
            px.set(e.clientX);
            py.set(e.clientY);
          }}
        >
          {!reduce && <HoverPreview card={hoveredCard} x={px} y={py} />}
          <Section n="01" label="Assessments" note="Questions written for you from real documentation. Untimed, every one.">
            <div className="border-t hairline">
              {cards.slice(0, split).map((c, i) => (
                <ModeRow key={c.id} index={i + 1} {...c} onHover={setHovered} onStart={() => navigate(c.to)} />
              ))}
            </div>
          </Section>
          <Section n="02" label="Practice rounds" note="Produce evidence the way interviews do: code that runs, designs that are reviewed, a conversation.">
            <div className="border-t hairline">
              {cards.slice(split).map((c, i) => (
                <ModeRow key={c.id} index={split + i + 1} {...c} onHover={setHovered} onStart={() => navigate(c.to)} />
              ))}
            </div>
            <p className="mt-8 font-mono text-[11px] text-ink-400">
              Press <span className="kbd">1</span>–<span className="kbd">{cards.length}</span> to start a mode, or <span className="kbd">Ctrl</span>{' '}
              <span className="kbd">K</span> to go anywhere.
            </p>
          </Section>
        </div>
      )}
    </Page>
  );
}
