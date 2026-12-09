import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { AlertCircle, ArrowRight, Loader2, RefreshCw, Send, Square } from 'lucide-react';
import {
  startInterview,
  getInterview,
  sendAnswer,
  continueInterview,
  endInterview,
  getInterviewResults,
} from '../api/interviewApi';
import { useSession } from '../context/SessionContext';
import { Page, Section, Spinner, Meter } from '../ui/page';
import { EASE_OUT, InView, Odometer, ScrollWords, Tilt, Title, useReducedMotion } from '../ui/motion';

const MAX_CHARS = 6000;

/** Each panelist has a colour, used for their portrait ring and their name in the transcript. */
const SPEAKER = {
  moderator: { ring: '#A3A097', text: 'text-ink-300' },
  hr: { ring: '#E27D5B', text: 'text-ember-300' },
  technical: { ring: '#8299FA', text: 'text-mist-300' },
  behavioural: { ring: '#DDAE58', text: 'text-gold-300' },
  hiring_manager: { ring: '#BFCE63', text: 'text-volt-300' },
};

const PHASE_LABEL = {
  intro: 'Introductions',
  warmup: 'Warm-up',
  technical: 'Technical',
  behavioural: 'Behavioural',
  role_fit: 'Role fit',
  candidate_questions: 'Your questions',
  close: 'Wrap-up',
};
const PHASES = Object.keys(PHASE_LABEL);

const initials = (name) => name.slice(0, 1).toUpperCase();

export default function MockInterview() {
  const navigate = useNavigate();
  const { session, setSession } = useSession();

  const [view, setView] = useState('loading'); // loading | setup | chat | results
  const [iv, setIv] = useState(null);
  const [results, setResults] = useState(null);
  const [length, setLength] = useState(12);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsRetry, setNeedsRetry] = useState(false);
  const [error, setError] = useState(null);

  // Informational hints about HOW the answer was written (never used to block anything)
  const signals = useRef({ firstKeyAt: null, edits: 0, pasted: 0 });
  const bottomRef = useRef(null);

  const resetSignals = () => {
    signals.current = { firstKeyAt: null, edits: 0, pasted: 0 };
  };

  const showResults = useCallback(async (id) => {
    setResults(await getInterviewResults(id));
    setView('results');
  }, []);

  // Resume an interview in progress, otherwise show the setup screen
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const id = session?.interviewId;
      if (id) {
        try {
          const data = await getInterview(id);
          if (cancelled) return;
          if (data.status === 'active') {
            setIv(data);
            setNeedsRetry(data.awaiting === 'panelist');
            setView('chat');
            return;
          }
          if (data.status === 'completed') {
            await showResults(id);
            return;
          }
        } catch {
          /* fall through to setup */
        }
      }
      if (!cancelled) setView('setup');
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [iv?.turns.length, busy]);

  const guard = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const begin = () =>
    guard(async () => {
      const data = await startInterview({ jd_id: session.jdId, max_questions: length, ...(session.resumeId && { resume_id: session.resumeId }) });
      setSession((prev) => ({ ...(prev || {}), interviewId: data.interview_id }));
      setIv(data);
      setNeedsRetry(false);
      setView('chat');
    });

  const send = () =>
    guard(async () => {
      const content = draft.trim();
      if (!content) return;
      const s = signals.current;
      const clientSignals = {
        ...(s.firstKeyAt && { typing_ms: Math.min(3_600_000, Date.now() - s.firstKeyAt) }),
        edits: s.edits,
        pasted_chars: s.pasted,
      };
      // Show the answer immediately; the panel's reply follows
      setIv((cur) => ({ ...cur, awaiting: 'panelist', turns: [...cur.turns, { idx: cur.turns.length, role: 'candidate', speaker: 'candidate', speaker_name: 'You', content, phase: cur.phase }] }));
      setDraft('');
      resetSignals();
      try {
        const data = await sendAnswer(iv.interview_id, content, clientSignals);
        setIv(data);
        setNeedsRetry(false);
        if (data.status === 'completed') await showResults(data.interview_id);
      } catch (err) {
        // The answer is saved server-side; reload the transcript and offer a retry of the panel's turn
        try {
          const fresh = await getInterview(iv.interview_id);
          setIv(fresh);
          setNeedsRetry(fresh.awaiting === 'panelist');
          if (fresh.awaiting === 'candidate') setDraft(content); // nothing was recorded: give the text back
        } catch {
          setDraft(content);
        }
        throw err;
      }
    });

  const retry = () =>
    guard(async () => {
      const data = await continueInterview(iv.interview_id);
      setIv(data);
      setNeedsRetry(false);
      if (data.status === 'completed') await showResults(data.interview_id);
    });

  const finishEarly = () =>
    guard(async () => {
      if (!window.confirm('End the interview now? Only the questions you have answered will be scored.')) return;
      const out = await endInterview(iv.interview_id);
      if (out.status === 'abandoned') {
        setSession((prev) => ({ ...(prev || {}), interviewId: null }));
        setIv(null);
        setView('setup');
        return;
      }
      setResults(out.results);
      setView('results');
    });

  const startOver = () => {
    setSession((prev) => ({ ...(prev || {}), interviewId: null }));
    setIv(null);
    setResults(null);
    setDraft('');
    setError(null);
    setView('setup');
  };

  // ── Views ───────────────────────────────────────────────────────────────────
  if (view === 'loading') return <Spinner label="Loading" />;

  if (view === 'setup') {
    return <SetupView hasJd={Boolean(session?.jdId)} length={length} setLength={setLength} onBegin={begin} busy={busy} error={error} onGoJd={() => navigate('/job')} />;
  }

  if (view === 'results') {
    return <ResultsView results={results} onAgain={startOver} onModes={() => navigate('/mode')} onReport={() => navigate('/report')} />;
  }

  // chat
  const waiting = busy || iv.awaiting === 'panelist';
  const last = iv.turns.at(-1);
  const speaking = last && last.role === 'candidate' ? iv.panel.find((p) => p.key === nextSpeaker(iv.phase)) : null;
  const tooLong = draft.length > MAX_CHARS;
  const lastPanelist = [...iv.turns].reverse().find((t) => t.role !== 'candidate');
  const activeKey = waiting ? speaking?.key || 'moderator' : lastPanelist?.speaker;
  const asked = Math.min(iv.progress.asked, iv.progress.budget);

  return (
    <div className="grid gap-8 pt-4 lg:grid-cols-12">
      {/* The room: who is on the panel, where the interview is, how far along */}
      <aside className="lg:col-span-3">
        <div className="space-y-8 lg:sticky lg:top-24">
          <div>
            <h1 className="display-md">Mock Interview</h1>
            <p className="mt-2 font-mono text-[11px] text-ink-400">
              {PHASE_LABEL[iv.phase]} · question {asked} of {iv.progress.budget}
            </p>
          </div>
          <p className="font-display text-[clamp(3.5rem,6vw,5.5rem)] font-semibold leading-none tracking-[-0.05em] text-white" aria-hidden="true">
            {String(asked).padStart(2, '0')}
            <span className="font-mono text-base font-normal tracking-normal text-ink-400"> / {iv.progress.budget}</span>
          </p>
          <ul className="space-y-3" aria-label="The panel">
            {iv.panel.map((p) => (
              <li key={p.key} className={`flex items-center gap-3 transition-opacity duration-300 ${activeKey && activeKey !== p.key ? 'opacity-45' : ''}`}>
                <Portrait name={p.name} speaker={p.key} size={36} active={activeKey === p.key} />
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium text-white">{p.name}</span>
                  <span className="block truncate text-[11.5px] text-ink-400">{p.title}</span>
                </span>
                {waiting && activeKey === p.key && <VoiceBars className="ml-auto" />}
              </li>
            ))}
          </ul>
          <ol className="relative space-y-2 border-l border-white/10 pl-4" aria-label="Phases">
            {PHASES.map((ph) => {
              const at = PHASES.indexOf(iv.phase);
              const i = PHASES.indexOf(ph);
              return (
                <li key={ph} className={`relative text-[13px] ${i === at ? 'text-white' : i < at ? 'text-ink-300' : 'text-ink-500'}`} aria-current={i === at ? 'step' : undefined}>
                  {i === at && <motion.span layoutId="phase-dot" className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-volt-400" />}
                  {PHASE_LABEL[ph]}
                </li>
              );
            })}
          </ol>
          <button onClick={finishEarly} disabled={busy} className="btn-ghost">
            <Square className="h-3.5 w-3.5" /> End interview
          </button>
        </div>
      </aside>

      {/* The transcript */}
      <section className="flex min-h-[70vh] flex-col lg:col-span-9" aria-label="Transcript">
        <div className="h-[3px] overflow-hidden rounded-full bg-white/10">
          <motion.div className="h-full rounded-full bg-volt-400" initial={false} animate={{ width: `${(iv.progress.asked / iv.progress.budget) * 100}%` }} transition={{ duration: 0.8, ease: EASE_OUT }} />
        </div>
        <div className="flex-1 space-y-8 py-8" aria-live="polite">
          {iv.turns.map((t) => (
            <Message key={t.idx} turn={t} />
          ))}
          {waiting && !needsRetry && (
            <div className="flex items-center gap-3 text-sm text-ink-300" role="status">
              <VoiceBars />
              {speaking ? `${speaking.name} is typing...` : 'The panel is thinking...'}
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {error && !needsRetry && (
          <p role="alert" className="pb-3 text-sm text-ember-400">
            {error.message}
          </p>
        )}
        {needsRetry && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-gold-400/25 bg-gold-500/10 p-4 text-sm text-gold-200">
            <span>{error?.message || 'The panel hit a problem.'} Your answer is saved.</span>
            <button onClick={retry} disabled={busy} className="btn-ghost shrink-0">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Try again
            </button>
          </div>
        )}

        <div className="sticky bottom-24 rounded-[26px] border border-white/10 bg-ink-900/90 p-2 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] backdrop-blur-xl transition-[border-color] focus-within:border-volt-400/50">
          <label htmlFor="answer" className="sr-only">
            Your answer
          </label>
          <textarea
            id="answer"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (!signals.current.firstKeyAt) signals.current.firstKeyAt = Date.now();
              if (e.key === 'Backspace' || e.key === 'Delete') signals.current.edits += 1;
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !waiting && draft.trim() && !tooLong) send();
            }}
            onPaste={(e) => {
              signals.current.pasted += (e.clipboardData?.getData('text') || '').length;
            }}
            disabled={waiting || needsRetry}
            rows={3}
            placeholder={waiting ? 'Waiting for the panel...' : 'Type your answer. Ctrl+Enter to send.'}
            className="w-full resize-none bg-transparent px-4 py-3 text-[15.5px] leading-relaxed text-ink-100 placeholder:text-ink-500 focus:outline-none disabled:opacity-60"
          />
          <div className="flex items-center justify-between px-3 pb-1">
            <span className={`font-mono text-[11px] tabular ${tooLong ? 'text-ember-400' : 'text-ink-400'}`}>
              {draft.length} / {MAX_CHARS}
            </span>
            <button onClick={send} disabled={waiting || needsRetry || !draft.trim() || tooLong} className="btn-primary">
              <Send className="h-4 w-4" /> Send
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Who speaks after the candidate answers in this phase (display only; the server decides). */
function nextSpeaker(phase) {
  return { intro: 'hr', warmup: 'technical', technical: 'technical', behavioural: 'behavioural', role_fit: 'hiring_manager', candidate_questions: 'hiring_manager' }[phase] || 'moderator';
}

/** Five bars moving like a voice level: someone on the panel is composing. */
function VoiceBars({ className = '' }) {
  const reduce = useReducedMotion();
  return (
    <span className={`inline-flex h-4 items-end gap-[3px] ${className}`} aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <motion.span
          key={i}
          className="w-[3px] rounded-full bg-volt-400"
          initial={{ height: 4 }}
          animate={reduce ? { height: 8 } : { height: [4, 14, 6, 12, 4] }}
          transition={reduce ? { duration: 0 } : { duration: 0.9, repeat: Infinity, delay: i * 0.12, ease: 'easeInOut' }}
        />
      ))}
    </span>
  );
}

/** An initial in a coloured ring; when active, the ring turns and glows. */
function Portrait({ name, speaker, size = 44, active }) {
  const c = SPEAKER[speaker] || SPEAKER.moderator;
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }} aria-hidden="true">
      <motion.span
        className="absolute inset-0 rounded-full"
        style={{ background: `conic-gradient(from 0deg, ${c.ring}, transparent 70%, ${c.ring})` }}
        animate={active ? { rotate: 360, opacity: 1 } : { rotate: 0, opacity: 0.35 }}
        transition={active ? { rotate: { duration: 3, repeat: Infinity, ease: 'linear' }, opacity: { duration: 0.3 } } : { duration: 0.3 }}
      />
      <span className="absolute inset-[2px] grid place-items-center rounded-full bg-ink-900 font-display font-semibold text-white" style={{ fontSize: size * 0.4 }}>
        {initials(name)}
      </span>
    </span>
  );
}

function Message({ turn }) {
  const mine = turn.role === 'candidate';
  const c = SPEAKER[turn.speaker] || SPEAKER.moderator;
  return (
    <motion.div
      initial={{ opacity: 0, y: 18, filter: 'blur(8px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ duration: 0.55, ease: EASE_OUT }}
      className={mine ? 'ml-auto max-w-[85%] sm:max-w-[75%]' : 'max-w-[92%]'}
    >
      <p className={`mb-2 flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-eyebrow ${mine ? 'justify-end text-ink-400' : c.text}`}>
        {!mine && <Portrait name={turn.speaker_name} speaker={turn.speaker} size={22} />}
        <span>{turn.speaker_name}</span>
        {turn.speaker_title && <span className="normal-case tracking-normal text-ink-400">· {turn.speaker_title}</span>}
        {turn.intent === 'follow_up' && <span className="rounded-full border border-gold-400/40 px-1.5 text-gold-300">follow-up</span>}
      </p>
      {mine ? (
        <div className="whitespace-pre-wrap rounded-[22px] rounded-tr-md border border-volt-400/25 bg-volt-400/[0.06] px-5 py-4 text-[15px] leading-relaxed text-ink-100">{turn.content}</div>
      ) : (
        <p className="whitespace-pre-wrap text-[clamp(1.05rem,1.4vw,1.3rem)] leading-[1.5] text-white">{turn.content}</p>
      )}
    </motion.div>
  );
}

// ── Setup ─────────────────────────────────────────────────────────────────────

const PANEL = [
  ['Morgan', 'Interview Lead', 'moderator'],
  ['Priya', 'HR Partner', 'hr'],
  ['Alex', 'Senior Engineer', 'technical'],
  ['Sam', 'Engineering Manager', 'behavioural'],
  ['Jordan', 'Hiring Manager', 'hiring_manager'],
];

function SetupView({ hasJd, length, setLength, onBegin, busy, error, onGoJd }) {
  return (
    <Page
      index="02"
      section="Practise"
      title="Face the|*panel.*"
      lede="A panel of AI interviewers, tailored to your target role and what we know about you. Text only, and there is no timer."
    >
      <Section n="01" label="The panel" note="Five people, five agendas. Technical questions come from your knowledge graph.">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {PANEL.map(([name, title, key], i) => (
            <InView key={key} delay={i * 0.07}>
              <Tilt className="panel flex flex-col items-center px-4 py-7 text-center">
                <Portrait name={name} speaker={key} size={72} active />
                <p className="display-sm mt-5">{name}</p>
                <p className="mt-1 text-[12.5px] text-ink-400">{title}</p>
              </Tilt>
            </InView>
          ))}
        </div>
      </Section>
      <Section n="02" label="Length" note="You are scored on content, and on text-based communication indicators (hedging, filler words, specificity, structure). This is not voice analysis.">
        <div className="grid gap-8 md:grid-cols-12 md:items-end">
          <div className="md:col-span-4">
            <label htmlFor="len" className="label">
              How many questions?
            </label>
            <p className="mt-3 font-display text-[clamp(5rem,10vw,8rem)] font-semibold leading-[0.85] tracking-[-0.05em] text-white tabular" aria-hidden="true">
              {length}
            </p>
            <p className="mt-3 font-mono text-[11px] text-ink-400">≈ {Math.round(length * 1.6)} minutes at a relaxed pace · no timer</p>
          </div>
          <div className="md:col-span-8">
            <input id="len" type="range" min={6} max={24} step={1} value={length} onChange={(e) => setLength(Number(e.target.value))} className="w-full accent-volt-400" />
            <div className="mt-2 flex justify-between font-mono text-[10px] text-ink-400">
              <span>6</span>
              <span>24</span>
            </div>
            <div className="mt-8">
              {error && (
                <p role="alert" className="mb-4 text-sm text-ember-400">
                  {error.message}
                </p>
              )}
              {hasJd ? (
                <button onClick={onBegin} disabled={busy} className="btn-primary px-8 py-4 text-[15px]" data-cursor="Begin">
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : null} Start interview <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <div className="rounded-2xl border border-gold-400/25 bg-gold-500/10 p-4 text-sm text-gold-200">
                  Add a job description first so the panel knows what role to interview you for.{' '}
                  <button className="underline underline-offset-2" onClick={onGoJd}>
                    Go to job description
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </Section>
    </Page>
  );
}

// ── Results ───────────────────────────────────────────────────────────────────

const DIM_LABEL = { technical: 'Technical', behavioural: 'Behavioural', role_fit: 'Role fit', communication: 'Communication' };
const tone = (s) => (s >= 7.5 ? 'bg-volt-400' : s >= 5 ? 'bg-gold-400' : 'bg-ember-400');

function Bar({ label, value, big }) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className={big ? 'display-sm' : 'text-[14px] text-ink-200'}>{label}</span>
        <span className="font-mono text-sm text-white tabular">{value == null ? 'n/a' : `${value}/10`}</span>
      </div>
      <Meter value={value ?? 0} max={10} tone={tone(value ?? 0)} label={`${label}: ${value ?? 'not assessed'} out of 10`} />
    </div>
  );
}

function ResultsView({ results: r, onAgain, onModes, onReport }) {
  const n = r.narrative;
  const c = r.communication;
  return (
    <div>
      <header className="grid gap-10 pb-12 pt-6 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-5">
          <p className="label">
            <span className="text-volt-400">(result)</span> out of 10
          </p>
          <p className="mt-4 font-display text-[clamp(7rem,18vw,15rem)] font-semibold leading-[0.8] tracking-[-0.06em] text-white">
            {r.overall != null ? <Odometer value={r.overall} /> : '–'}
          </p>
        </div>
        <div className="lg:col-span-7">
          <Title text="Interview|*feedback.*" className="display-lg" />
          <p className="mt-4 text-[15px] text-ink-300">
            {r.role} · {r.answers_evaluated} answers scored{r.trend != null && ` · ${r.trend >= 1 ? 'improved' : r.trend <= -1 ? 'faded' : 'steady'} through the interview`}
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <button onClick={onReport} className="btn-primary px-6 py-3.5">
              Full report <ArrowRight className="h-4 w-4" />
            </button>
            <button onClick={onModes} className="btn-ghost px-6 py-3.5">
              Practise weak areas
            </button>
            <button onClick={onAgain} className="btn-ghost px-6 py-3.5">
              Another interview
            </button>
          </div>
        </div>
      </header>

      {n && (
        <Section n="01" label="Summary">
          <ScrollWords text={n.summary} className="font-display text-[clamp(1.4rem,2.4vw,2.2rem)] font-medium leading-[1.2] tracking-[-0.02em] text-white" />
          <div className="mt-12 grid gap-8 sm:grid-cols-3">
            <ListBlock title="Strengths" items={n.strengths} tone="text-volt-300" />
            <ListBlock title="To improve" items={n.improvements} tone="text-gold-300" />
            <ListBlock title="Next steps" items={n.next_steps} tone="text-mist-300" />
          </div>
        </Section>
      )}

      <Section n="02" label="Scores">
        <div className="grid gap-8 sm:grid-cols-2">
          {Object.entries(DIM_LABEL).map(([k, label]) => (
            <Bar key={k} label={label} value={r.dimensions[k]} big />
          ))}
        </div>
      </Section>

      <Section n="03" label="Communication" note={r.note}>
        <div className="grid gap-8 sm:grid-cols-3">
          <Bar label="Confidence" value={c.confidence} />
          <Bar label="Clarity" value={c.clarity} />
          <Bar label="Specificity" value={c.specificity} />
        </div>
        <p className="mt-6 font-mono text-[11px] text-ink-400">
          Hedging: {c.hedges_per_100 ?? 'n/a'} per 100 words · Filler words: {c.fillers_per_100 ?? 'n/a'} per 100 words
          {c.ownership != null && ` · Ownership in stories: ${c.ownership}/10`}
        </p>
      </Section>

      {(r.per_skill.length > 0 || r.competencies.length > 0) && (
        <Section n="04" label="By skill and theme">
          <div className="grid gap-10 sm:grid-cols-2">
            {r.per_skill.length > 0 && (
              <div className="space-y-5">
                <p className="label">By skill</p>
                {r.per_skill.map((s) => (
                  <Bar key={s.name} label={s.display} value={s.score} />
                ))}
              </div>
            )}
            {r.competencies.length > 0 && (
              <div className="space-y-5">
                <p className="label">Behavioural themes</p>
                {r.competencies.map((s) => (
                  <Bar key={s.name} label={s.display} value={s.score} />
                ))}
              </div>
            )}
          </div>
        </Section>
      )}

      {r.graph?.insights?.length > 0 && (
        <Section n="05" label="Compared with your profile">
          <ul className="space-y-3">
            {r.graph.insights.map((i) => (
              <li key={i.skill + i.type} className="border-l-2 border-mist-400 pl-4 text-[15px] text-ink-200">
                {i.message}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section n="06" label="Answer by answer">
        <details>
          <summary className="btn-ghost cursor-pointer select-none list-none">Answer by answer ({r.answers.filter((a) => a.question).length})</summary>
          <ol className="mt-6 border-t hairline">
            {r.answers
              .filter((a) => a.question)
              .map((a) => (
                <li key={a.turn_idx} className="space-y-2 border-b hairline py-6">
                  <div className="flex justify-between gap-3 font-mono text-[11px] text-ink-400">
                    <span>
                      {PHASE_LABEL[a.phase]}
                      {a.topic && ` · ${a.topic}`}
                    </span>
                    <span className="text-white">{a.score == null ? 'not scored' : `${a.score}/10`}</span>
                  </div>
                  <p className="text-[15px] text-ink-100">{a.question}</p>
                  <p className="whitespace-pre-wrap border-l-2 border-white/15 pl-4 text-sm text-ink-400">&ldquo;{a.answer}&rdquo;</p>
                  {a.strengths?.length > 0 && <p className="text-xs text-volt-300">Good: {a.strengths.join('; ')}</p>}
                  {a.gaps?.length > 0 && <p className="text-xs text-gold-300">To improve: {a.gaps.join('; ')}</p>}
                  {a.indicators && (a.indicators.hedges?.length > 0 || a.indicators.fillers?.length > 0) && (
                    <p className="text-xs text-ink-400">
                      {a.indicators.hedges?.length > 0 && <>Hedging: {a.indicators.hedges.join(', ')}. </>}
                      {a.indicators.fillers?.length > 0 && <>Fillers: {a.indicators.fillers.join(', ')}.</>}
                    </p>
                  )}
                </li>
              ))}
          </ol>
        </details>
      </Section>
      {r.graph?.consultation_id == null && (
        <p className="flex items-center gap-1 text-xs text-ember-400">
          <AlertCircle className="h-3 w-3" /> This report was not checked against your knowledge graph.
        </p>
      )}
    </div>
  );
}

function ListBlock({ title, items, tone: t }) {
  return (
    <div>
      <p className={`label mb-3 ${t}`}>{title}</p>
      <ul className="space-y-2 text-[14.5px] text-ink-200">
        {items.map((x) => (
          <li key={x} className="flex gap-2">
            <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-current opacity-60" aria-hidden="true" />
            {x}
          </li>
        ))}
      </ul>
    </div>
  );
}
