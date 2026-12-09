import { Children, cloneElement, isValidElement, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useSession } from '../context/SessionContext';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import {
  getOnboarding,
  saveAnswers,
  generateFollowups,
  saveFollowupAnswers,
  completeOnboarding,
} from '../api/onboardingApi';
import { Page, Spinner, ErrorNote, Empty } from '../ui/page';
import { EASE_OUT, useReducedMotion } from '../ui/motion';

const STEPS = ['Your goals', 'Rate your skills', 'A few questions'];

const LEVELS = [
  [1, 'Never used'],
  [2, 'Beginner'],
  [3, 'Comfortable'],
  [4, 'Strong'],
  [5, 'Expert'],
];

const SELF_LEVEL_LABEL = { student: 'Student', junior: 'Junior', mid: 'Mid-level', senior: 'Senior', lead: 'Lead' };
const STYLE_LABEL = { reading: 'Reading', practice: 'Hands-on practice', video: 'Video', mixed: 'A mix' };
const TIMELINES = [2, 4, 8, 12, 24];
const HOURS = [3, 5, 10, 15, 20];

const STATUS_LABEL = {
  missing: 'Not on your profile yet',
  claimed_unverified: 'On your resume · not verified',
  self_reported: 'Self-rated',
  doubtful_claim: 'On your resume',
  verified_weak: 'Assessed · needs work',
  verified_ok: 'Assessed · solid',
  verified_strong: 'Assessed · strong',
};

export default function Onboarding() {
  const navigate = useNavigate();
  const { setSession } = useSession();
  const markOnboarded = () => setSession((prev) => ({ ...(prev || {}), onboarded: true }));
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState({});
  const [ratings, setRatings] = useState({}); // skill name -> level
  const [followups, setFollowups] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = async () => {
    setLoadError(null);
    try {
      const s = await getOnboarding();
      setState(s);
      if (s.status === 'completed' || s.profile?.onboarding_status === 'completed') markOnboarded();
      setProfile(s.profile);
      setRatings(Object.fromEntries(s.skills_to_rate.filter((x) => x.rating).map((x) => [x.name, x.rating])));
      setFollowups(s.followups);
    } catch (err) {
      setLoadError(err);
    }
  };

  useEffect(() => {
    load();
    // Load once on open; `load` is also the retry action, so it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goalsValid = useMemo(
    () =>
      profile.target_role?.trim().length >= 2 &&
      profile.timeline_weeks &&
      profile.weekly_hours &&
      profile.self_level &&
      profile.learning_style,
    [profile]
  );
  const ratedCount = Object.keys(ratings).length;

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const toSkills = () =>
    run(async () => {
      await saveAnswers({
        profile: { ...profile, concerns: profile.concerns?.trim() || null },
      });
      setStep(1);
    });

  const toFollowups = () =>
    run(async () => {
      await saveAnswers({ ratings: Object.entries(ratings).map(([skill, level]) => ({ skill, level })) });
      // The knowledge graph now includes these ratings, so the follow-ups can react to them.
      setFollowups(await generateFollowups());
      setStep(2);
    });

  const finish = () =>
    run(async () => {
      const answers = followups.filter((f) => f.answer?.trim()).map((f) => ({ id: f.id, answer: f.answer.trim() }));
      if (answers.length) await saveFollowupAnswers(answers);
      await completeOnboarding();
      markOnboarded();
      navigate('/mode');
    });

  // ── Load states ─────────────────────────────────────────────────────────────
  if (loadError) {
    const noGraph = loadError.code === 'GRAPH_EMPTY';
    return (
      <Page index="01" section="Prepare" title="Calibrate">
        <Empty
          title={noGraph ? 'Upload your resume first' : 'We could not load your onboarding'}
          action={
            noGraph ? (
              <Link to="/" className="btn-primary">
                Go to resume upload <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <button onClick={load} className="btn-ghost">
                <RefreshCw className="h-4 w-4" /> Try again
              </button>
            )
          }
        >
          {loadError.message}
        </Empty>
      </Page>
    );
  }
  if (!state) return <Spinner label="Loading" />;

  return (
    <Page
      index="01"
      section="Prepare"
      title="Calibrate the|*instrument.*"
      lede="Your answers go straight into your knowledge graph, so every question and report is tailored to you."
    >
      {!state.target && (
        <div className="mb-8 rounded-2xl border border-gold-400/25 bg-gold-500/10 p-4 text-sm text-gold-200">
          You haven&apos;t added a job description yet, so we can only ask about your resume skills.{' '}
          <Link to="/job" className="underline underline-offset-2">
            Add one
          </Link>{' '}
          for a sharper plan.
        </div>
      )}

      <Stepper step={step} />

      <div className="mt-12">
        <ErrorNote className="mb-6">{error}</ErrorNote>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={{ opacity: 0, x: 60, filter: 'blur(6px)' }}
            animate={{ opacity: 1, x: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, x: -60, filter: 'blur(6px)' }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
          >
            {step === 0 && (
              <div className="border-t hairline">
                <Field label="Role you're preparing for" n="a">
                  <input
                    value={profile.target_role || ''}
                    onChange={(e) => setProfile({ ...profile, target_role: e.target.value })}
                    maxLength={120}
                    className="w-full border-0 border-b border-white/15 bg-transparent px-0 py-2 font-display text-[clamp(1.5rem,3vw,2.4rem)] font-medium text-white placeholder-ink-600 focus:border-volt-400 focus:outline-none focus:ring-0"
                    placeholder="e.g. Backend Engineer"
                  />
                </Field>
                <Field label="How many weeks until your interview?" n="b">
                  <Pills options={TIMELINES} value={profile.timeline_weeks} onChange={(v) => setProfile({ ...profile, timeline_weeks: v })} format={(v) => `${v} wk`} />
                </Field>
                <Field label="How many hours a week can you practise?" n="c">
                  <Pills options={HOURS} value={profile.weekly_hours} onChange={(v) => setProfile({ ...profile, weekly_hours: v })} format={(v) => `${v} h`} />
                </Field>
                <Field label="Where would you place yourself overall?" n="d">
                  <Pills options={state.options.self_levels} value={profile.self_level} onChange={(v) => setProfile({ ...profile, self_level: v })} format={(v) => SELF_LEVEL_LABEL[v]} />
                </Field>
                <Field label="How do you learn best?" n="e">
                  <Pills options={state.options.learning_styles} value={profile.learning_style} onChange={(v) => setProfile({ ...profile, learning_style: v })} format={(v) => STYLE_LABEL[v]} />
                </Field>
                <Field label="Anything worrying you about this interview? (optional)" n="f">
                  <textarea
                    value={profile.concerns || ''}
                    onChange={(e) => setProfile({ ...profile, concerns: e.target.value })}
                    rows={3}
                    maxLength={1000}
                    className="input resize-none"
                  />
                </Field>
                <Actions>
                  <Primary disabled={!goalsValid || busy} busy={busy} onClick={toSkills}>
                    Next: rate your skills
                  </Primary>
                </Actions>
              </div>
            )}

            {step === 1 && (
              <div>
                <p className="mb-8 max-w-2xl text-[15px] leading-relaxed text-ink-300">
                  These skills were chosen from your knowledge graph: what the role needs plus what&apos;s on your resume. Be honest — it only makes your plan better.
                </p>
                <ul className="border-t hairline">
                  {state.skills_to_rate.map((s) => (
                    <li key={s.name} className="grid gap-4 border-b hairline py-6 md:grid-cols-12 md:items-center">
                      <div className="md:col-span-4">
                        <span className="display-sm block">{s.display}</span>
                        <span className="mt-1 block font-mono text-[10.5px] text-ink-400">
                          {s.hint} · {STATUS_LABEL[s.status] || s.status}
                        </span>
                      </div>
                      <LevelMeter skill={s.display} value={ratings[s.name]} onChange={(lvl) => setRatings({ ...ratings, [s.name]: lvl })} />
                    </li>
                  ))}
                </ul>
                {state.skills_to_rate.length === 0 && <p className="text-sm text-ink-400">No skills to rate yet.</p>}
                <Actions>
                  <button onClick={() => setStep(0)} disabled={busy} className="btn-ghost">
                    <ArrowLeft className="h-4 w-4" /> Back
                  </button>
                  <Primary disabled={ratedCount === 0 || busy} busy={busy} onClick={toFollowups}>
                    Next ({ratedCount} of {state.skills_to_rate.length} rated)
                  </Primary>
                </Actions>
              </div>
            )}

            {step === 2 && (
              <div>
                {followups.length === 0 ? (
                  <div className="flex items-center gap-3 text-lg text-volt-300">
                    <CheckCircle2 className="h-5 w-5" />
                    Everything lines up — no clarifying questions needed.
                  </div>
                ) : (
                  <>
                    <p className="mb-8 max-w-2xl text-[15px] leading-relaxed text-ink-300">
                      Your graph shows a few things that don&apos;t quite line up. A sentence or two each helps us get this right (optional).
                    </p>
                    <div className="border-t hairline">
                      {followups.map((f, i) => (
                        <div key={f.id} className="grid gap-4 border-b hairline py-8 md:grid-cols-12">
                          <label htmlFor={`fu-${i}`} className="display-sm md:col-span-5">
                            <span className="mr-3 font-mono text-[11px] text-volt-400">Q{i + 1}</span>
                            {f.question}
                          </label>
                          <textarea
                            id={`fu-${i}`}
                            value={f.answer || ''}
                            onChange={(e) => setFollowups(followups.map((x) => (x.id === f.id ? { ...x, answer: e.target.value } : x)))}
                            rows={3}
                            maxLength={1000}
                            className="input resize-none md:col-span-7"
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <Actions>
                  <button onClick={() => setStep(1)} disabled={busy} className="btn-ghost">
                    <ArrowLeft className="h-4 w-4" /> Back
                  </button>
                  <Primary disabled={busy} busy={busy} onClick={finish}>
                    Finish &amp; continue
                  </Primary>
                </Actions>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </Page>
  );
}

// ── Pieces ────────────────────────────────────────────────────────────────────

/** Three giant numerals; a line fills between them as you go (goal-gradient: the end is visible). */
function Stepper({ step }) {
  return (
    <ol className="grid grid-cols-3 gap-4" aria-label="Progress">
      {STEPS.map((label, i) => {
        const state = i < step ? 'done' : i === step ? 'now' : 'next';
        return (
          <li key={label} aria-current={i === step ? 'step' : undefined} className="relative">
            <div className="relative h-[3px] overflow-hidden rounded-full bg-white/10">
              <motion.div
                className="absolute inset-y-0 left-0 rounded-full bg-volt-400"
                initial={false}
                animate={{ width: state === 'next' ? '0%' : state === 'done' ? '100%' : '35%' }}
                transition={{ duration: 0.8, ease: EASE_OUT }}
              />
            </div>
            <p
              className={`mt-4 font-display text-[clamp(2.4rem,6vw,5rem)] font-semibold leading-none tracking-[-0.04em] transition-colors duration-500 ${
                state === 'now' ? 'text-white' : state === 'done' ? 'text-volt-400' : 'outline-text'
              }`}
            >
              {state === 'done' ? '✓' : `0${i + 1}`}
            </p>
            <p className={`mt-2 text-sm ${state === 'next' ? 'text-ink-400' : 'text-ink-200'}`}>{label}</p>
          </li>
        );
      })}
    </ol>
  );
}

/** Five segments, filled up to your level, like a meter. Each is a radio, so it works with keys too. */
function LevelMeter({ skill, value, onChange }) {
  const reduce = useReducedMotion();
  return (
    <div className="md:col-span-8" role="radiogroup" aria-label={`Rate your ${skill} skill`}>
      <div className="grid grid-cols-5 gap-1.5">
        {LEVELS.map(([lvl, label]) => {
          const on = value != null && lvl <= value;
          return (
            <button
              key={lvl}
              role="radio"
              aria-checked={value === lvl}
              onClick={() => onChange(lvl)}
              className="group relative overflow-hidden rounded-xl border border-white/10 px-2 py-3 text-left transition-colors hover:border-white/25"
            >
              <motion.span
                aria-hidden="true"
                className="absolute inset-0 origin-left bg-volt-400"
                initial={false}
                animate={{ scaleX: on ? 1 : 0 }}
                transition={reduce ? { duration: 0 } : { duration: 0.35, ease: EASE_OUT, delay: on ? (lvl - 1) * 0.05 : (5 - lvl) * 0.03 }}
              />
              <span className={`relative block font-mono text-sm font-medium ${on ? 'text-ink-950' : 'text-white'}`}>{lvl}</span>
              <span className={`relative block truncate text-[11.5px] ${on ? 'text-ink-900' : 'text-ink-400'}`}>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A labelled field. The label names whatever control is inside (an input, a textarea or a group of options). */
function Field({ label, n, children }) {
  const id = useId();
  const labelled = Children.map(children, (child) => (isValidElement(child) ? cloneElement(child, { 'aria-labelledby': id }) : child));
  return (
    <div className="grid gap-4 border-b hairline py-7 md:grid-cols-12 md:items-center">
      <p id={id} className="text-[17px] font-medium text-ink-100 md:col-span-5">
        <span className="mr-3 font-mono text-[11px] text-volt-400">{n}</span>
        {label}
      </p>
      <div className="md:col-span-7">{labelled}</div>
    </div>
  );
}

/** A choice of pills; the selection glides between them (one shared layout id per group). */
function Pills({ options, value, onChange, format, 'aria-labelledby': labelledBy }) {
  const group = useId();
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((o) => {
        const on = value === o;
        return (
          <button
            key={o}
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o)}
            className={`relative rounded-full border px-4 py-2 text-[14px] transition-colors duration-200 ${on ? 'border-transparent text-ink-950' : 'border-white/12 text-ink-200 hover:border-white/30 hover:text-white'}`}
          >
            {on && <motion.span layoutId={`pill-${group}`} className="absolute inset-0 rounded-full bg-volt-400" transition={{ type: 'spring', stiffness: 500, damping: 36 }} />}
            <span className="relative">{format(o)}</span>
          </button>
        );
      })}
    </div>
  );
}

function Actions({ children }) {
  return <div className="flex items-center justify-between gap-3 pt-10">{children}</div>;
}

function Primary({ children, busy, ...props }) {
  return (
    <button {...props} className="btn-primary ml-auto px-7 py-3.5">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {children}
      {!busy && <ArrowRight className="h-4 w-4" />}
    </button>
  );
}
