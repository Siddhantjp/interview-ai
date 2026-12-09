import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  BrainCircuit,
  ShieldCheck,
  ShieldAlert,
  Loader2,
  CheckCircle2,
  XCircle,
  MinusCircle,
  ChevronRight,
  AlertCircle,
  FileText,
} from 'lucide-react';
import api from '../api/axiosInstance';
import { reportQuestion, generateAssessment, checkAnswer, nextAdaptive, sendTestEvent } from '../api/testApi';
import { useSession } from '../context/SessionContext';
import SourceLink from '../components/SourceLink';
import { EASE_OUT, InView, Odometer, Scramble, Title, useReducedMotion } from '../ui/motion';
import { Burst, DotField, ParticleText, shake } from '../ui/fx';
import { Meter, Section } from '../ui/page';

// ── States ────────────────────────────────────────────────────────────────────
const STATE = {
  LOADING: 'loading', //       preparing the assessment
  READY: 'ready', //           answering
  SUBMITTING: 'submitting', // grading
  ERROR: 'error',
};

const MODE_COPY = {
  quiz: { loading: 'Preparing your quiz...', submit: 'Finish quiz' },
  test: { loading: 'Preparing your test...', submit: 'Submit test' },
  exam: { loading: 'Preparing your exam...', submit: 'Submit exam' },
  adaptive: { loading: 'Preparing your adaptive assessment...', submit: 'Finish' },
  review: { loading: 'Gathering the questions you missed...', submit: 'Finish review' },
};

// ── Helper: strip correct_answer just in case backend sends it ────────────────
function safeQuestions(qs) {
  return (qs || []).map(({ correct_answer: _, ...q }) => q);
}

const csv = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

export default function SkillTest() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const mode = params.get('mode') || 'test';
  const copy = MODE_COPY[mode] || MODE_COPY.test;
  const { session, setSession } = useSession();

  const [pageState, setPageState] = useState(STATE.LOADING);
  const [errorMessage, setErrorMessage] = useState(null);
  const [testId, setTestId] = useState(null);
  const [config, setConfig] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState({}); // { [questionIndex]: answerString }
  const [feedback, setFeedback] = useState({}); // { [questionIndex]: check result } (quiz / review)
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [result, setResult] = useState(null);

  // Stable refs so callbacks don't re-create when state changes
  const sessionRef = useRef(session);
  useEffect(() => { sessionRef.current = session; }, [session]);
  const generationStarted = useRef(false); // guards React StrictMode double-invocation
  const finishing = useRef(false);

  const instant = config?.feedback === 'instant';
  const adaptive = Boolean(config?.adaptive);
  const isExam = mode === 'exam';

  // ── Create the assessment on mount ─────────────────────────────────────────
  const generate = useCallback(async (force = false) => {
    if (!force && generationStarted.current) return;
    generationStarted.current = true;

    const sess = sessionRef.current;
    if (!sess?.jdId) {
      setErrorMessage('Please add a job description first so we know what to assess.');
      setPageState(STATE.ERROR);
      return;
    }

    setPageState(STATE.LOADING);
    setResult(null);
    setAnswers({});
    setFeedback({});
    setCurrentIdx(0);
    finishing.current = false;
    try {
      const data = await generateAssessment({
        jd_id: sess.jdId,
        ...(sess.resumeId && { resume_id: sess.resumeId }),
        mode,
        ...(params.get('count') && { count: Number(params.get('count')) }),
        ...(csv(params.get('skills')) && { skills: csv(params.get('skills')) }),
      });
      setTestId(data.test_id);
      setConfig(data.config);
      setQuestions(safeQuestions(data.questions));
      setPageState(STATE.READY);
    } catch (err) {
      generationStarted.current = false; // allow retry
      setErrorMessage(err.message || 'Failed to prepare the assessment. Please try again.');
      setPageState(STATE.ERROR);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    generate();
  }, [generate]);

  const handleRetry = () => {
    generationStarted.current = false;
    generate(true);
  };

  // ── Answers ─────────────────────────────────────────────────────────────────
  const handleAnswer = (value) => setAnswers((prev) => ({ ...prev, [currentIdx]: value }));

  const saveAnswer = async (idx, value) => {
    await api.post(`/test/${testId}/answer`, { question_index: idx, user_answer: String(value).trim() });
  };

  // ── Finish: flush answers, then grade ───────────────────────────────────────
  const finish = useCallback(async (latest = answers) => {
    if (finishing.current) return;
    finishing.current = true;
    setPageState(STATE.SUBMITTING);
    try {
      // Flush every answer that is not already locked by an instant check. Late/locked ones are ignored by the server.
      await Promise.allSettled(
        Object.entries(latest)
          .filter(([idx, ans]) => !feedback[idx] && String(ans).trim() !== '')
          .map(([idx, ans]) => saveAnswer(Number(idx), ans))
      );
      const { data } = await api.post(`/test/${testId}/submit`);
      setResult(data);
      setPageState(STATE.READY);
      setSession((prev) => ({ ...(prev || {}), testId }));
    } catch (err) {
      finishing.current = false;
      setErrorMessage(err.message || 'Failed to submit. Please try again.');
      setPageState(STATE.ERROR);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers, feedback, testId]);

  // ── Exam: integrity signals (informational only) ───────────────────────────
  useEffect(() => {
    if (!isExam || !testId || result) return undefined;
    const send = (type) => sendTestEvent(testId, { type }).catch(() => {});
    const onVisibility = () => send(document.hidden ? 'hidden' : 'visible');
    const onBlur = () => send('blur');
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
    };
  }, [isExam, testId, result]);

  // ── Actions ─────────────────────────────────────────────────────────────────
  const run = async (fn) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = () =>
    run(async () => {
      const value = String(answers[currentIdx] ?? '').trim();
      const out = await checkAnswer(testId, currentIdx, value);
      setFeedback((f) => ({ ...f, [currentIdx]: out }));
    });

  const handleNext = () =>
    run(async () => {
      const value = String(answers[currentIdx] ?? '').trim();
      if (adaptive) {
        await saveAnswer(currentIdx, value);
        const out = await nextAdaptive(testId);
        if (out.done) return finish({ ...answers, [currentIdx]: value });
        setQuestions((qs) => (qs.some((x) => x.index === out.question.index) ? qs : [...qs, ...safeQuestions([out.question])]));
        setCurrentIdx(out.question.index);
        return undefined;
      }
      if (!instant) await saveAnswer(currentIdx, value).catch(() => {}); // flushed again on submit
      setCurrentIdx((i) => i + 1);
      return undefined;
    });

  // ── Keyboard: options by number/letter, Enter to continue, Ctrl/Cmd+Enter from a written answer ─────
  useEffect(() => {
    if (pageState !== STATE.READY || result) return undefined;
    const onKey = (e) => {
      const q = questions[currentIdx];
      if (!q || busy || e.altKey) return;
      const tag = e.target?.tagName || '';
      const typing = /TEXTAREA|INPUT|SELECT/.test(tag) || e.target?.isContentEditable;
      const fb = feedback[currentIdx];
      if (q.type === 'multiple_choice' && !typing && !fb && !e.metaKey && !e.ctrlKey) {
        const k = e.key.toLowerCase();
        const idx = /^[1-9]$/.test(k) ? Number(k) - 1 : /^[a-h]$/.test(k) ? k.charCodeAt(0) - 97 : -1;
        if (idx >= 0 && q.options?.[idx] != null) {
          e.preventDefault();
          handleAnswer(q.options[idx]);
          return;
        }
      }
      if (e.key !== 'Enter' || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return;
      if (typing && !(e.metaKey || e.ctrlKey)) return;
      const ans = String(answers[currentIdx] ?? '').trim();
      const last = !adaptive && currentIdx === questions.length - 1;
      e.preventDefault();
      if (instant && !fb) {
        if (ans) handleCheck();
      } else if (last) {
        if (ans || isExam) finish();
      } else if (ans || isExam) {
        handleNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ── Render ──────────────────────────────────────────────────────────────────

  // Results first: if we have them, show them regardless of other state
  if (result) {
    return (
      <ResultsScreen
        result={result}
        testId={testId}
        questions={questions}
        onContinue={() => navigate('/report')}
      />
    );
  }

  if (pageState === STATE.LOADING) {
    return <LoadingPanel message={copy.loading} sub="Your knowledge graph is choosing what to ask: the skills your target role needs and your evidence has not proven yet." />;
  }

  if (pageState === STATE.SUBMITTING) {
    return <LoadingPanel message="Grading your answers…" sub="Each written answer is checked point by point against its rubric, then your knowledge graph is updated." />;
  }

  if (pageState === STATE.ERROR) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col justify-center gap-6">
        <p className="eyebrow text-ember-400">Something stopped us</p>
        <div className="flex items-start gap-3 rounded-2xl border border-ember-400/25 bg-ember-500/10 p-5 text-ember-200">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="text-sm leading-relaxed">{errorMessage}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {testId && (
            <button onClick={() => { setPageState(STATE.READY); finish(); }} className="btn-primary">
              Retry submit
            </button>
          )}
          <button onClick={handleRetry} className={testId ? 'btn-ghost' : 'btn-primary'}>
            {testId ? 'Start over' : 'Try Again'}
          </button>
          {mode === 'review' && (
            <button onClick={() => navigate('/mode')} className="btn-ghost">
              Back
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── Question screen ───────────────────────────────────────────────────────
  const q = questions[currentIdx];
  if (!q) return <LoadingPanel message="One moment…" sub="" />;
  const totalQuestions = adaptive ? config.count : questions.length;
  const currentAnswer = answers[currentIdx] ?? '';
  const hasAnswer = String(currentAnswer).trim().length > 0;
  const fb = feedback[currentIdx];
  const isLastQuestion = !adaptive && currentIdx === questions.length - 1;
  const words = q.type === 'multiple_choice' ? 0 : String(currentAnswer).trim().split(/\s+/).filter(Boolean).length;
  const pad = (n) => String(n).padStart(2, '0');
  const remaining = Math.max(0, Math.min(3, totalQuestions - currentIdx - 1));

  return (
    <div className="mx-auto flex min-h-[78vh] max-w-[1100px] flex-col pt-4">
      {/* Instrument strip: where you are, how it is going, what is being probed */}
      <div className="mb-10">
        <div className="mb-5 flex items-end justify-between gap-4">
          <p className="flex items-baseline gap-3" aria-live="polite">
            <span className="sr-only">
              Question {currentIdx + 1} {adaptive ? `(adaptive: up to ${config.count})` : `of ${totalQuestions}`}
            </span>
            <span aria-hidden="true" className="relative inline-block h-[0.9em] overflow-hidden font-display text-[clamp(4rem,9vw,7.5rem)] font-semibold leading-[0.9] tracking-[-0.05em] text-white">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={currentIdx}
                  className="block"
                  initial={{ y: '100%' }}
                  animate={{ y: '0%' }}
                  exit={{ y: '-100%' }}
                  transition={{ duration: 0.55, ease: EASE_OUT }}
                >
                  {pad(currentIdx + 1)}
                </motion.span>
              </AnimatePresence>
            </span>
            <span aria-hidden="true" className="font-mono text-sm text-ink-400">
              / {adaptive ? `≤${pad(config.count)}` : pad(totalQuestions)}
            </span>
          </p>
          <div className="flex flex-col items-end gap-2 text-right">
            <span className="label">{mode}</span>
            <span className="rounded-full border border-white/15 px-3 py-1 font-mono text-[11px] text-ink-200">
              {q.skill} · {q.difficulty}
            </span>
          </div>
        </div>
        <div className="flex gap-1" aria-hidden="true">
          {Array.from({ length: totalQuestions }, (_, i) => {
            const done = i < currentIdx;
            const verdict = feedback[i];
            const color = verdict ? (verdict.score >= 6 ? 'bg-volt-400' : 'bg-ember-400') : done ? 'bg-ink-300' : 'bg-white/10';
            return (
              <div key={i} className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                <div className={`absolute inset-0 rounded-full transition-colors duration-500 ${i === currentIdx ? '' : color}`} />
                {i === currentIdx && (
                  <motion.div layoutId="q-current" className="absolute inset-0 rounded-full bg-volt-400" transition={{ type: 'spring', stiffness: 400, damping: 35 }} />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* The deck: the card in front is the question; the edges behind are the questions still to come. */}
      <div className="relative isolate flex flex-1 flex-col pt-9">
        {Array.from({ length: remaining }, (_, k) => (
          <motion.div
            key={`ghost-${k}`}
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 top-9 rounded-[32px] border border-white/[0.12] bg-ink-800"
            initial={false}
            animate={{ y: -(k + 1) * 12, scale: 1 - (k + 1) * 0.035, opacity: 0.7 - k * 0.2 }}
            transition={{ type: 'spring', stiffness: 260, damping: 26 }}
            style={{ zIndex: -1 - k }}
          />
        ))}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={currentIdx}
            initial={{ opacity: 0, y: -24, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: -70, y: -12, rotate: -2, transition: { duration: 0.28, ease: [0.4, 0, 1, 1] } }}
            transition={{ type: 'spring', stiffness: 240, damping: 26 }}
            className="relative flex flex-1 flex-col rounded-[32px] border border-white/10 bg-ink-900/95 p-6 shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)] backdrop-blur-xl sm:p-10"
          >
            {/* Why: the graph's reasoning is a measurement, so it speaks in mono */}
            <div className="mb-8 flex flex-wrap gap-x-6 gap-y-2 font-mono text-[11px]">
              {q.graph_basis?.reason && (
                <p className="flex items-center gap-1.5 text-mist-300" data-testid="graph-basis">
                  <BrainCircuit className="h-3.5 w-3.5" aria-hidden="true" />
                  Why this question: {q.graph_basis.reason}
                </p>
              )}
              <p className={`flex items-center gap-1.5 ${q.grounded ? 'text-volt-400' : 'text-gold-300'}`} data-testid="grounding">
                {q.grounded ? <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />}
                {q.grounded ? 'Written from official documentation and fact-checked' : 'AI-written from general knowledge (not checked against a source)'}
              </p>
            </div>

            <h1 className="mb-10 max-w-[30ch] font-display text-[clamp(1.6rem,2.7vw,2.5rem)] font-medium leading-[1.12] tracking-[-0.02em] text-white">{q.question_text}</h1>

            {q.type === 'multiple_choice' ? (
              <MCOptions options={q.options || []} selected={currentAnswer} onSelect={fb ? () => {} : handleAnswer} disabled={Boolean(fb)} feedback={fb} />
            ) : (
              <div className="group relative rounded-3xl border border-white/10 bg-white/[0.02] transition-[border-color,box-shadow] duration-200 focus-within:border-volt-400/60 focus-within:shadow-[0_0_0_4px_rgba(191,206,99,0.1)]">
                <textarea
                  value={currentAnswer}
                  onChange={(e) => handleAnswer(e.target.value)}
                  onPaste={() => isExam && sendTestEvent(testId, { type: 'paste', question_index: currentIdx }).catch(() => {})}
                  disabled={Boolean(fb)}
                  rows={7}
                  placeholder="Explain it the way you would to an interviewer: the idea, how it works, and the trade-offs."
                  aria-label="Your answer"
                  className="w-full resize-none bg-transparent p-6 text-[16px] leading-relaxed text-ink-100 placeholder:text-ink-500 focus:outline-none disabled:opacity-70"
                />
                <div className="flex items-center justify-between border-t hairline px-6 py-3 font-mono text-[11px] text-ink-400">
                  <span className="tabular">
                    {words} {words === 1 ? 'word' : 'words'}
                  </span>
                  <span>
                    <span className="kbd">Ctrl</span> <span className="kbd">↵</span> to continue
                  </span>
                </div>
              </div>
            )}

            <AnimatePresence>{fb && <FeedbackPanel fb={fb} question={q} />}</AnimatePresence>

            {actionError && (
              <p role="alert" className="mt-4 text-sm text-ember-400">
                {actionError}
              </p>
            )}

            <div className="mt-auto flex flex-wrap items-center justify-between gap-4 pt-10">
              <span className="flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] text-ink-400">
                {q.type === 'multiple_choice' && !fb && (
                  <span>
                    <span className="kbd">1</span>–<span className="kbd">{Math.min(9, q.options?.length || 4)}</span> choose · <span className="kbd">↵</span> continue
                  </span>
                )}
                {/* An exam can always be handed in early, whatever kind of question is showing. */}
                {isExam && !isLastQuestion && (
                  <button onClick={() => finish()} disabled={busy} className="link-draw text-ink-300 hover:text-white">
                    Submit exam now
                  </button>
                )}
              </span>

              {instant && !fb ? (
                <button onClick={handleCheck} disabled={!hasAnswer || busy} className="btn-primary min-w-[200px] py-3.5">
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Check answer
                </button>
              ) : isLastQuestion ? (
                <button onClick={() => finish()} disabled={(!hasAnswer && !isExam) || busy} className="btn-primary min-w-[200px] py-3.5">
                  <CheckCircle2 className="h-4 w-4" />
                  {copy.submit}
                </button>
              ) : (
                <button onClick={handleNext} disabled={(!hasAnswer && !isExam) || busy} className="btn-primary group min-w-[200px] py-3.5">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {adaptive ? 'Next' : 'Next Question'}
                  <ChevronRight className="h-4 w-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
                </button>
              )}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

// ── Instant feedback (quiz / review) ───────────────────────────────────────────
const CRITERION_ICON = {
  yes: <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-volt-400" />,
  partial: <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" />,
  no: <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-ember-400" />,
};

function FeedbackPanel({ fb, question }) {
  const good = fb.score >= 6;
  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 24 }}
      className={`relative mt-8 overflow-hidden rounded-3xl border p-6 ${good ? 'border-volt-400/30 bg-volt-400/[0.06]' : 'border-ember-400/30 bg-ember-500/[0.07]'}`}
      role="status"
    >
      <div className="flex items-end justify-between gap-3">
        <span className={`font-display text-[clamp(1.8rem,3.4vw,2.8rem)] font-semibold leading-none tracking-[-0.03em] ${good ? 'text-volt-300' : 'text-ember-300'}`}>
          {good ? 'Nice work' : 'Not quite'}
        </span>
        <span className="font-mono text-2xl text-ink-100 tabular">
          <Odometer value={fb.score} />
          <span className="text-sm text-ink-400">/10</span>
        </span>
      </div>
      {fb.feedback && <p className="mt-4 text-[15px] leading-relaxed text-ink-200">{fb.feedback}</p>}
      {fb.criteria && (
        <ul className="mt-4 space-y-2">
          {fb.criteria.map((c, i) => (
            <motion.li
              key={c.point}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.15 + i * 0.06 }}
              className="flex items-start gap-2 text-sm text-ink-300"
            >
              {CRITERION_ICON[c.status]}
              <span>{c.point}</span>
            </motion.li>
          ))}
        </ul>
      )}
      {question.type === 'multiple_choice' && (
        <p className="mt-4 text-sm text-ink-300">
          Correct answer: <span className="font-medium text-white">{fb.correct_answer}</span>
        </p>
      )}
      {fb.explanation && <p className="mt-3 text-[13px] leading-relaxed text-ink-400">{fb.explanation}</p>}
      {fb.sources?.length > 0 && (
        <p className="mt-3 font-mono text-[11px] text-ink-400">
          Source:{' '}
          {fb.sources.map((s, i) => (
            <span key={s.url}>
              {i > 0 && '; '}
              <SourceLink url={s.url}>{s.title}</SourceLink> ({s.license})
            </span>
          ))}
        </p>
      )}
    </motion.div>
  );
}

// ── Multiple Choice Options ───────────────────────────────────────────────────
/** Options are big targets with letter keys. Choosing one sends a shockwave from it; when the answer is
 *  revealed (quiz), the right one lights up and a wrong choice shakes. */
function MCOptions({ options, selected, onSelect, disabled = false, feedback }) {
  return (
    <div className="grid gap-3" role="radiogroup" aria-label="Answer options">
      {options.map((opt, i) => {
        const isSelected = selected === opt;
        const revealed = Boolean(feedback && feedback.correct_answer != null);
        const isRight = revealed && opt === feedback.correct_answer;
        const isWrong = revealed && isSelected && !isRight;
        return (
          <motion.button
            key={i}
            type="button"
            role="radio"
            aria-checked={isSelected}
            onClick={() => onSelect(opt)}
            disabled={disabled}
            whileTap={disabled ? undefined : { scale: 0.985 }}
            animate={isWrong ? shake : undefined}
            className={`group relative flex w-full items-center gap-5 rounded-2xl border p-5 text-left transition-[border-color,background-color,color] duration-200 ease-out disabled:cursor-default ${
              isRight
                ? 'border-volt-400 bg-volt-400/[0.1] text-white'
                : isWrong
                  ? 'border-ember-400/70 bg-ember-500/[0.08] text-white'
                  : isSelected
                    ? 'border-volt-400/70 bg-volt-400/[0.07] text-white'
                    : 'border-white/10 bg-white/[0.015] text-ink-200 hover:border-white/25 hover:bg-white/[0.04]'
            }`}
          >
            {isSelected && !revealed && <Burst key={opt} className="rounded-2xl" />}
            {isRight && <Burst className="rounded-2xl" />}
            <span
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border font-mono text-xs transition-colors duration-200 ${
                isRight || (isSelected && !isWrong)
                  ? 'border-volt-400 bg-volt-400 text-ink-950'
                  : isWrong
                    ? 'border-ember-400 bg-ember-400 text-ink-950'
                    : 'border-white/15 text-ink-400 group-hover:border-white/30 group-hover:text-ink-200'
              }`}
              aria-hidden="true"
            >
              {String.fromCharCode(65 + i)}
            </span>
            <span className="text-[16px] leading-snug">{opt}</span>
          </motion.button>
        );
      })}
    </div>
  );
}

// ── Loading Panel ─────────────────────────────────────────────────────────────
function LoadingPanel({ message, sub }) {
  return (
    <div className="relative -mx-[var(--gutter)] flex min-h-[78vh] flex-col justify-end overflow-hidden px-[var(--gutter)] pb-16" role="status" aria-live="polite">
      <div className="absolute inset-0 opacity-80 [mask-image:linear-gradient(to_bottom,black_30%,transparent)]" aria-hidden="true">
        <DotField cell={13} />
      </div>
      <div className="relative">
        <Scramble text="Untimed. Take the time you need." className="label text-volt-400" />
        <p className="display-lg mt-6 max-w-[18ch]">
          {message}
          <span className="inline-block w-[0.5em] animate-caret text-volt-400" aria-hidden="true">
            _
          </span>
        </p>
        {sub && <p className="mt-6 max-w-xl text-[16px] leading-relaxed text-ink-300">{sub}</p>}
        <div className="relative mt-10 h-[3px] max-w-xl overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          <div className="absolute inset-y-0 left-0 w-1/3 animate-scan rounded-full bg-gradient-to-r from-transparent via-volt-400 to-transparent" />
        </div>
      </div>
    </div>
  );
}

// ── Results Screen ────────────────────────────────────────────────────────────
const REPORT_REASONS = [
  ['incorrect', 'The answer is wrong'],
  ['ambiguous', 'More than one answer could be right'],
  ['off_topic', 'Not relevant to this skill'],
  ['too_easy', 'Too easy'],
  ['too_hard', 'Too hard'],
  ['other', 'Something else'],
];

/** Lets the user flag a bad question; reports feed the question bank's quality control. */
function ReportQuestion({ testId, index }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('incorrect');
  const [state, setState] = useState('idle'); // idle | sending | sent | error

  if (!testId) return null;
  if (state === 'sent') return <span className="text-xs text-volt-400">Thanks — we&apos;ll review it.</span>;
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="text-xs text-ink-400 underline underline-offset-2 hover:text-ink-200">
        Report a problem
      </button>
    );
  }
  const send = async () => {
    setState('sending');
    try {
      await reportQuestion(testId, index, { reason });
      setState('sent');
    } catch {
      setState('error');
    }
  };
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <label htmlFor={`rep-${index}`} className="sr-only">Reason</label>
      <select
        id={`rep-${index}`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="rounded-md border border-white/15 bg-ink-900 px-2 py-1 text-ink-200"
      >
        {REPORT_REASONS.map(([v, label]) => (
          <option key={v} value={v}>{label}</option>
        ))}
      </select>
      <button onClick={send} disabled={state === 'sending'} className="rounded-md bg-white/10 px-2 py-1 text-white hover:bg-white/15 disabled:opacity-50">
        Send
      </button>
      {state === 'error' && <span className="text-ember-400">Could not send</span>}
    </span>
  );
}

function ResultsScreen({ result, testId, questions, onContinue }) {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const score = result.overall_score ?? result.score;
  const score10 = result.overall_score_10;
  const perSkill = result.per_skill || [];
  const insights = result.insights || [];
  const scoredByIndex = {};
  for (const sa of result.answers_scored || []) {
    scoredByIndex[sa.question_index] = sa;
  }
  const rubricByIndex = {};
  for (const qs of result.question_scores || []) {
    rubricByIndex[qs.question_index] = qs;
  }
  const integrity = result.integrity;
  const flagged = integrity && integrity.blur + integrity.hidden + integrity.paste + integrity.copy > 0;

  const verdict = score == null ? 'Submitted' : score >= 75 ? 'Strong signal' : score >= 50 ? 'Getting there' : 'Clear gaps to close';
  const tone = score == null ? '#F6F3EC' : score >= 75 ? '#BFCE63' : score >= 50 ? '#DDAE58' : '#E27D5B';
  const INSIGHT = {
    gap_closed: ['Gap closed', 'text-volt-400'],
    gap_confirmed: ['Gap confirmed', 'text-ember-400'],
    claimed_weak: ['Claim not backed', 'text-gold-300'],
    strength_confirmed: ['Strength confirmed', 'text-volt-400'],
  };

  return (
    <div>
      {/* ── The reading: the number assembles out of particles ── */}
      <section className="relative grid gap-10 pb-12 pt-6 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-7">
          <p className="label mb-2">
            <span className="text-volt-400">(result)</span> {score10 != null ? `${score10} / 10 average` : 'scored'}
          </p>
          <div className="relative h-[clamp(180px,32vh,330px)]" aria-hidden="true">
            {score != null && !reduce ? (
              <ParticleText words={[`${Math.round(score)}%`]} color={tone} step={4} />
            ) : (
              <p className="font-display text-[clamp(7rem,20vw,16rem)] font-semibold leading-none tracking-[-0.05em]" style={{ color: tone }}>
                {score != null ? `${Math.round(score)}%` : '–'}
              </p>
            )}
          </div>
          <p className="sr-only">Test score: {score != null ? `${Math.round(score)} out of 100` : 'not available'}</p>
        </div>
        <div className="lg:col-span-5">
          <Title text={verdict} className="display-lg" delay={0.4} />
          <p className="mt-5 max-w-md text-[16px] leading-relaxed text-ink-300">
            Every answer has been written into your knowledge graph, so your next questions and your report already reflect it.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <button onClick={onContinue} className="btn-primary group px-7 py-3.5" data-cursor="Report">
              View Full Report
              <ChevronRight className="h-4 w-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
            </button>
            <button onClick={() => navigate('/interview')} className="btn-ghost px-6 py-3.5">
              Mock Interview
            </button>
          </div>
        </div>
      </section>

      {perSkill.length > 0 && (
        <Section n="01" label="Skill breakdown" note="Each skill scored from the answers that probed it.">
          <ul className="border-t hairline">
            {perSkill.map((s, i) => {
              const pct = Math.round((s.score / 10) * 100);
              const bar = pct >= 70 ? 'bg-volt-400' : pct >= 40 ? 'bg-gold-400' : 'bg-ember-400';
              return (
                <InView as="li" key={s.skill} delay={i * 0.05} className="grid gap-3 border-b hairline py-6 md:grid-cols-12 md:items-center">
                  <span className="display-sm capitalize md:col-span-4">{s.skill}</span>
                  <div className="md:col-span-6">
                    <Meter value={pct} tone={bar} />
                    {s.reasoning && <p className="mt-3 text-[13px] leading-relaxed text-ink-400">{s.reasoning}</p>}
                  </div>
                  <span className="font-mono text-sm text-ink-200 tabular md:col-span-2 md:text-right">
                    {s.score}/10 · {s.question_count}Q
                  </span>
                </InView>
              );
            })}
          </ul>
        </Section>
      )}

      {insights.length > 0 && (
        <Section n="02" label="What changed in your graph" note="Evidence moves skills between states: claimed, proven, gap.">
          <ul className="grid gap-4 sm:grid-cols-2">
            {insights.map((ins, i) => {
              const [label, color] = INSIGHT[ins.type] || ['Update', 'text-ink-300'];
              return (
                <InView as="li" key={i} delay={i * 0.06} className="panel p-5">
                  <p className={`font-mono text-[10.5px] uppercase tracking-eyebrow ${color}`}>{label}</p>
                  <p className="mt-3 text-[15px] text-ink-200">
                    <span className="font-bold capitalize text-white">{ins.skill}</span>
                    <span className="text-ink-400"> — {ins.message}</span>
                  </p>
                </InView>
              );
            })}
          </ul>
        </Section>
      )}

      {flagged && (
        <p className="mb-6 rounded-2xl border border-white/10 p-4 text-xs text-ink-400">
          Exam activity recorded: {integrity.blur + integrity.hidden} time(s) the window lost focus, {integrity.paste} paste(s). This is shown for your own awareness and does not
          change your score.
        </p>
      )}

      <Section n="03" label="Answer review" note={`${questions.length} questions, with the rubric each answer was graded against.`}>
        <details className="group">
          <summary className="btn-ghost cursor-pointer select-none list-none">Answer Review ({questions.length} questions)</summary>
          <ol className="mt-6 border-t hairline">
            {questions.map((q, i) => {
              const scored = scoredByIndex[i];
              const isCorrect = scored?.is_correct ?? null;
              const userAnswer = scored?.user_answer;
              return (
                <li key={i} className="grid gap-3 border-b hairline py-6 md:grid-cols-12">
                  <span className="flex items-start gap-2 font-mono text-[11px] text-ink-400 md:col-span-1">
                    Q{i + 1}
                    {isCorrect === true && <CheckCircle2 className="h-4 w-4 text-volt-400" aria-label="correct" />}
                    {isCorrect === false && <AlertCircle className="h-4 w-4 text-ember-400" aria-label="incorrect" />}
                    {isCorrect === null && <FileText className="h-4 w-4 text-ink-400" aria-hidden="true" />}
                  </span>
                  <div className="md:col-span-11">
                    <p className="text-[15px] text-ink-100">{q.question_text}</p>
                    <p className={`mt-3 rounded-xl px-3 py-2 text-[13px] ${isCorrect === false ? 'bg-ember-500/10 text-ember-200' : userAnswer ? 'bg-white/[0.04] text-ink-300' : 'bg-gold-500/10 text-gold-300'}`}>
                      {userAnswer ? `Your answer: ${userAnswer}` : '⚠ Not answered'}
                    </p>
                    {rubricByIndex[i]?.feedback && (
                      <p className="mt-3 text-[13px] text-ink-400">
                        <span className="text-ink-200">Feedback ({rubricByIndex[i].score}/10):</span> {rubricByIndex[i].feedback}
                        {rubricByIndex[i].low_confidence && <span className="text-gold-300"> · graded with lower confidence</span>}
                      </p>
                    )}
                    {rubricByIndex[i]?.criteria && (
                      <ul className="mt-2 space-y-1">
                        {rubricByIndex[i].criteria.map((c) => (
                          <li key={c.point} className="flex items-start gap-2 text-[13px] text-ink-400">
                            {CRITERION_ICON[c.status]}
                            <span>{c.point}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-ink-400">
                        {q.sources?.length > 0 ? (
                          <>
                            Source:{' '}
                            {q.sources.map((s, si) => (
                              <span key={s.url}>
                                {si > 0 && '; '}
                                <SourceLink url={s.url} className="text-volt-300 underline underline-offset-2 hover:text-volt-200">
                                  {s.title}
                                </SourceLink>{' '}
                                ({s.license})
                              </span>
                            ))}
                          </>
                        ) : (
                          'No source — written from general knowledge'
                        )}
                      </p>
                      <ReportQuestion testId={testId} index={q.index ?? i} />
                    </div>
                    {q.sources?.length > 0 && <p className="mt-1 text-[11px] text-ink-400">{q.sources.map((s) => s.attribution).join(' · ')}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </details>
      </Section>
    </div>
  );
}
