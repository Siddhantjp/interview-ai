import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { AlertCircle, ArrowLeft, ArrowUpRight, CheckCircle2, ChevronRight, Lightbulb, Loader2, Play, Send, Sparkles, XCircle } from 'lucide-react';
import { generateProblem, getCatalogue, getProblem, getRecommendations, runCode, submitCode } from '../api/codingApi';
import { useSession } from '../context/SessionContext';
import { Page, Section, Segmented, Spinner, ErrorNote } from '../ui/page';
import { EASE_OUT, InView, Title } from '../ui/motion';
import { shake } from '../ui/fx';

const DIFF = {
  easy: 'text-volt-300 border-volt-400/30',
  medium: 'text-gold-300 border-gold-400/30',
  hard: 'text-ember-300 border-ember-400/30',
};
const KIND = { python: 'Python', sql: 'SQL' };

const Badge = ({ difficulty }) => (
  <span className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] ${DIFF[difficulty] || 'border-white/15 text-ink-300'}`}>{difficulty}</span>
);

/** A very small markdown subset: paragraphs, fenced code, `inline code` and **bold**. */
function Markdown({ text }) {
  const parts = String(text).split(/```(?:\w+)?\n([\s\S]*?)```/g);
  const inline = (s) =>
    s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((t, i) =>
      t.startsWith('`') ? (
        <code key={i} className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[0.82em] text-volt-200">
          {t.slice(1, -1)}
        </code>
      ) : t.startsWith('**') ? (
        <strong key={i} className="text-white">
          {t.slice(2, -2)}
        </strong>
      ) : (
        t
      ),
    );
  return (
    <div className="space-y-4 text-[15px] leading-relaxed text-ink-200">
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="overflow-x-auto rounded-2xl border border-white/10 bg-ink-950 p-4 font-mono text-xs text-ink-100">
            <code>{p.trimEnd()}</code>
          </pre>
        ) : (
          p
            .split(/\n{2,}/)
            .filter(Boolean)
            .map((para, j) => <p key={`${i}-${j}`}>{inline(para.trim())}</p>)
        ),
      )}
    </div>
  );
}

function Table({ columns, rows, caption }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-white/[0.04] text-ink-300">
          <tr>
            {columns.map((c) => (
              <th key={c} className="px-3 py-1.5 text-left font-mono font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-white/[0.06]">
              {r.map((v, j) => (
                <td key={j} className="px-3 py-1.5 font-mono text-ink-200">
                  {v === null ? <span className="text-ink-400">NULL</span> : String(v)}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td className="px-3 py-1.5 text-ink-400" colSpan={columns.length}>
                (no rows)
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ── List ────────────────────────────────────────────────────────────────────────

function ProblemList() {
  const navigate = useNavigate();
  const { session } = useSession();
  const [data, setData] = useState(null);
  const [recs, setRecs] = useState(null);
  const [recError, setRecError] = useState(null);
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState(null);
  const [generating, setGenerating] = useState(null);

  useEffect(() => {
    getCatalogue().then(setData).catch(setError);
    getRecommendations(session?.jdId).then(setRecs).catch(setRecError);
  }, [session?.jdId]);

  const generate = async (kind) => {
    setGenerating(kind);
    setError(null);
    try {
      const out = await generateProblem({ kind, ...(session?.jdId && { jd_id: session.jdId }) });
      navigate(`/practice/code/${out.problem_id}`);
    } catch (err) {
      setError(err);
    } finally {
      setGenerating(null);
    }
  };

  if (!data && !error) return <Spinner label="Loading problems" />;
  const problems = (data?.problems || []).filter((p) => filter === 'all' || p.kind === filter);
  const kinds = ['sql', ...(data?.python_available ? ['python'] : [])];

  return (
    <Page
      index="02"
      section="Practise"
      title="Code that|*runs.*"
      lede="Write real Python functions and SQL queries. Your code is run against hidden tests, and a first pass counts as evidence in your knowledge graph."
      aside={
        <div className="flex flex-wrap gap-3">
          {kinds.map((k) => (
            <button key={k} onClick={() => generate(k)} disabled={!!generating} className="btn-ghost px-5 py-3">
              {generating === k ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} New {KIND[k]} problem
            </button>
          ))}
          {generating && <p className="w-full text-xs text-ink-400">Writing a problem and checking it by running it. This can take up to a minute.</p>}
        </div>
      }
    >
      {data && !data.python_available && (
        <p className="mb-6 flex gap-2 rounded-2xl border border-gold-400/25 bg-gold-500/10 px-4 py-3 text-sm text-gold-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> SQL practice is ready. The Python runner has not been installed on this server yet, so Python problems are not shown.
        </p>
      )}
      <ErrorNote className="mb-6">{error?.message}</ErrorNote>

      <Section n="01" label="Recommended for you" note="Chosen by your knowledge graph: what the role needs and you have not yet proven.">
        {!recs && !recError && <p className="text-sm text-ink-400">Checking your knowledge graph…</p>}
        {recError && <p className="text-sm text-gold-300">{recError.message}</p>}
        {recs?.recommendations.length === 0 && <p className="text-sm text-ink-400">Nothing to recommend right now. Browse the list below.</p>}
        <div className="grid gap-4 md:grid-cols-2">
          {recs?.recommendations.map((r, i) => (
            <InView key={r.problem_id} delay={i * 0.06}>
              <button
                onClick={() => navigate(`/practice/code/${r.problem_id}`)}
                data-cursor="Solve"
                className="spotlight group flex h-full w-full flex-col justify-between gap-6 rounded-[24px] border border-volt-400/25 bg-volt-400/[0.04] p-6 text-left transition-colors hover:border-volt-400/60"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="font-mono text-[10.5px] uppercase tracking-eyebrow text-volt-400">{KIND[r.kind]}</span>
                  <Badge difficulty={r.difficulty} />
                </span>
                <span>
                  <span className="display-sm block">{r.title}</span>
                  <span className="mt-2 block text-[13px] text-ink-300">
                    {r.skill}: {r.reason}
                  </span>
                </span>
                <ArrowUpRight className="h-5 w-5 self-end text-volt-400 transition-transform duration-300 group-hover:-translate-y-1 group-hover:translate-x-1" aria-hidden="true" />
              </button>
            </InView>
          ))}
        </div>
      </Section>

      <Section
        n="02"
        label="All problems"
        aside={
          <Segmented
            id="code-filter"
            label="Filter problems"
            value={filter}
            onChange={setFilter}
            options={[{ value: 'all', label: 'All' }, ...kinds.map((k) => ({ value: k, label: KIND[k] }))]}
          />
        }
      >
        <ul className="border-t hairline">
          {problems.map((p, i) => (
            <InView as="li" key={p.id} y={14} delay={Math.min(i, 10) * 0.03}>
              <button
                onClick={() => navigate(`/practice/code/${p.id}`)}
                className="group grid w-full grid-cols-12 items-center gap-3 border-b hairline py-5 text-left transition-colors hover:bg-white/[0.02]"
              >
                <span className="col-span-1 flex">
                  {p.my_passed ? (
                    <CheckCircle2 className="h-5 w-5 text-volt-400" aria-label="Solved" />
                  ) : (
                    <span className="h-5 w-5 rounded-full border border-dashed border-ink-400" aria-label="Not solved" role="img" />
                  )}
                </span>
                <span className="col-span-11 min-w-0 sm:col-span-7">
                  <span className="block truncate font-display text-[clamp(1.2rem,2vw,1.7rem)] font-medium tracking-[-0.02em] text-white transition-transform duration-300 group-hover:translate-x-2">
                    {p.title}
                  </span>
                  <span className="mt-1 block font-mono text-[11px] text-ink-400">
                    {KIND[p.kind]} · {p.skill_name}
                    {p.my_attempts > 0 && ` · ${p.my_attempts} attempt${p.my_attempts === 1 ? '' : 's'}`}
                    {p.source === 'generated' && ' · AI-written, verified by running'}
                  </span>
                </span>
                <span className="col-span-11 col-start-2 flex items-center justify-between gap-3 sm:col-span-4 sm:col-start-auto sm:justify-end">
                  <Badge difficulty={p.difficulty} />
                  <ChevronRight className="h-5 w-5 text-ink-400 transition-transform duration-300 group-hover:translate-x-1 group-hover:text-volt-400" aria-hidden="true" />
                </span>
              </button>
            </InView>
          ))}
        </ul>
        {problems.length === 0 && <p className="text-sm text-ink-400">No problems here yet.</p>}
      </Section>
    </Page>
  );
}

// ── Workspace ───────────────────────────────────────────────────────────────────

/** Test results arrive one at a time, like a test runner printing them: a tile per test. */
function Results({ out, kind }) {
  if (!out) return null;
  const good = out.status === 'passed';
  const tone = good ? 'border-volt-400/40 bg-volt-400/[0.07]' : out.status === 'timeout' ? 'border-gold-400/40 bg-gold-500/10' : 'border-ember-400/40 bg-ember-500/10';
  const title = { passed: 'All tests passed', failed: 'Some tests failed', error: kind === 'sql' ? 'Your query has a problem' : 'Your code has a problem', timeout: 'Your code took too long' }[out.status];
  const total = out.total ?? out.results.length;
  const passed = out.passed ?? out.results.filter((r) => r.passed).length;
  return (
    <div className="space-y-3" aria-live="polite">
      <motion.div
        key={`${out.status}-${passed}-${total}`}
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={good ? { opacity: 1, y: 0, scale: 1 } : { opacity: 1, y: 0, scale: 1, ...shake }}
        transition={{ duration: 0.4, ease: EASE_OUT }}
        className={`flex items-center justify-between gap-4 rounded-2xl border px-5 py-4 ${tone}`}
      >
        <div className="min-w-0">
          <p className={`text-[15px] font-bold ${good ? 'text-volt-200' : out.status === 'timeout' ? 'text-gold-200' : 'text-ember-200'}`}>
            {title} <span className="font-normal opacity-80">({passed}/{total})</span>
          </p>
          {out.message && <p className="mt-1 break-words font-mono text-xs text-ink-300">{out.message}</p>}
        </div>
        <span className={`font-display text-4xl font-semibold leading-none tracking-tight ${good ? 'text-volt-400' : 'text-ember-400'}`} aria-hidden="true">
          {passed}/{total}
        </span>
      </motion.div>
      {out.status !== 'error' &&
        out.results.map((r, i) => (
          <motion.div
            key={r.name}
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.1 + i * 0.09 }}
            className={`space-y-2 rounded-2xl border p-4 ${r.passed ? 'border-white/10 bg-white/[0.02]' : 'border-ember-400/25 bg-ember-500/[0.04]'}`}
          >
            <p className="flex items-center gap-2 text-sm text-ink-100">
              {r.passed ? <CheckCircle2 className="h-4 w-4 text-volt-400" aria-label="Passed" /> : <XCircle className="h-4 w-4 text-ember-400" aria-label="Failed" />}
              {r.name}
            </p>
            {!r.passed && r.message && <p className="break-words text-xs text-ink-300">{r.message}</p>}
            {r.columns && <Table columns={r.columns} rows={r.rows} caption={`Your result for ${r.name}`} />}
            {r.stdout && <pre className="overflow-x-auto rounded-lg bg-ink-950 p-2 text-xs text-ink-300">{r.stdout}</pre>}
          </motion.div>
        ))}
    </div>
  );
}

function Workspace({ id }) {
  const navigate = useNavigate();
  const [problem, setProblem] = useState(null);
  const [code, setCode] = useState('');
  const [out, setOut] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [hints, setHints] = useState(0);
  const editor = useRef(null);
  const gutter = useRef(null);

  useEffect(() => {
    let live = true;
    setProblem(null);
    setOut(null);
    setSubmitted(null);
    setHints(0);
    getProblem(id)
      .then((p) => {
        if (live) {
          setProblem(p);
          setCode(p.last_code || p.starter_code);
        }
      })
      .catch((err) => live && setError(err));
    return () => {
      live = false;
    };
  }, [id]);

  const go = useCallback(
    async (kind) => {
      setBusy(kind);
      setError(null);
      try {
        if (kind === 'run') {
          setOut(await runCode(id, code));
          setSubmitted(null);
        } else {
          const res = await submitCode(id, code);
          setOut(res);
          setSubmitted(res);
          setProblem((p) => ({ ...p, my_attempts: res.attempt_no, solved: p.solved || res.status === 'passed' }));
        }
      } catch (err) {
        setError(err);
      } finally {
        setBusy(null);
      }
    },
    [id, code],
  );

  const onKeyDown = (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = e.target;
      const next = `${code.slice(0, s)}    ${code.slice(en)}`;
      setCode(next);
      requestAnimationFrame(() => editor.current && (editor.current.selectionStart = editor.current.selectionEnd = s + 4));
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !busy) {
      e.preventDefault();
      go('run');
    }
  };

  if (error && !problem) {
    return (
      <div className="mx-auto max-w-xl space-y-4 py-16">
        <ErrorNote>{error.message}</ErrorNote>
        <button onClick={() => navigate('/practice/code')} className="btn-ghost">
          <ArrowLeft className="h-4 w-4" /> Back to problems
        </button>
      </div>
    );
  }
  if (!problem) return <Spinner label="Loading problem" />;

  const hintsUnlocked = (problem.my_attempts ?? 0) >= 2 || submitted?.hints_unlocked;
  const lines = Math.max(code.split('\n').length, 14);
  const file = problem.kind === 'sql' ? 'solution.sql' : 'solution.py';

  return (
    <div className="pt-4">
      <button onClick={() => navigate('/practice/code')} className="link-draw mb-8 inline-flex items-center gap-1.5 text-sm text-ink-300 hover:text-white">
        <ArrowLeft className="h-4 w-4" /> All problems
      </button>
      <div className="grid gap-10 lg:grid-cols-12">
        <div className="min-w-0 space-y-7 lg:col-span-5">
          <div>
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <Badge difficulty={problem.difficulty} />
              <span className="font-mono text-[11px] text-ink-400">
                {KIND[problem.kind]} · {problem.skill}
                {problem.source === 'generated' && ' · AI-written and verified by running its own tests'}
              </span>
              {problem.solved && (
                <span className="flex items-center gap-1 text-xs text-volt-300">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Solved
                </span>
              )}
            </div>
            <Title text={problem.title} className="display-lg" />
          </div>
          <Markdown text={problem.statement} />

          {problem.schema && (
            <div className="space-y-2">
              <p className="label">Tables (SQLite)</p>
              <pre className="overflow-x-auto rounded-2xl border border-white/10 bg-ink-950 p-4 font-mono text-xs text-ink-100">{problem.schema}</pre>
            </div>
          )}

          {problem.examples.map((ex) => (
            <div key={ex.name} className="space-y-2">
              <p className="label">Example: {ex.name}</p>
              {problem.kind === 'sql' ? (
                <>
                  <pre className="overflow-x-auto whitespace-pre-wrap rounded-2xl border border-white/10 bg-ink-950 p-4 font-mono text-xs text-ink-200">{ex.data}</pre>
                  <p className="text-xs text-ink-400">Expected result{problem.ordered ? ' (in this order)' : ' (any order)'}:</p>
                  <Table columns={ex.expected.columns} rows={ex.expected.rows} caption={`Expected result for ${ex.name}`} />
                </>
              ) : (
                <pre className="overflow-x-auto rounded-2xl border border-white/10 bg-ink-950 p-4 font-mono text-xs text-ink-200">{`${problem.entrypoint}(${ex.args.map((a) => JSON.stringify(a)).join(', ')})\n=> ${JSON.stringify(ex.expected)}`}</pre>
              )}
            </div>
          ))}
          <p className="font-mono text-[11px] text-ink-400">
            {problem.hidden_tests} more test{problem.hidden_tests === 1 ? '' : 's'} are hidden and run when you submit.
          </p>

          {problem.hints?.length > 0 && (
            <div className="space-y-2">
              {problem.hints.slice(0, hints).map((h) => (
                <motion.p key={h} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-gold-400/25 bg-gold-500/10 px-4 py-3 text-sm text-gold-100">
                  {h}
                </motion.p>
              ))}
              {hints < problem.hints.length && (
                <button onClick={() => setHints(hints + 1)} disabled={!hintsUnlocked} className="flex items-center gap-1.5 text-sm text-gold-300 disabled:text-ink-500">
                  <Lightbulb className="h-4 w-4" /> {hintsUnlocked ? `Show hint ${hints + 1}` : 'Hints unlock after your second attempt'}
                </button>
              )}
            </div>
          )}
          <p className="font-mono text-[10.5px] text-ink-400">Checked against your knowledge graph (consultation {problem.graph.consultation_id.slice(0, 8)}).</p>
        </div>

        <div className="min-w-0 space-y-4 lg:col-span-7">
          <div className="lg:sticky lg:top-20">
            {/* The editor window */}
            <div className="overflow-hidden rounded-[22px] border border-white/10 bg-ink-950 shadow-[0_40px_100px_-30px_rgba(0,0,0,0.9)] transition-[border-color] focus-within:border-volt-400/50">
              <div className="flex items-center gap-3 border-b border-white/[0.07] px-4 py-2.5">
                <span className="flex gap-1.5" aria-hidden="true">
                  <span className="h-2.5 w-2.5 rounded-full bg-ember-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-gold-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-volt-400/80" />
                </span>
                <span className="rounded-md bg-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-ink-200">{file}</span>
                <span className="ml-auto font-mono text-[10.5px] text-ink-400">{code.split('\n').length} lines</span>
              </div>
              <div className="flex">
                <div ref={gutter} className="h-[22rem] select-none overflow-hidden border-r border-white/[0.06] py-4 pl-3 pr-3 text-right font-mono text-[13px] leading-[1.6] text-ink-600" aria-hidden="true">
                  {Array.from({ length: lines }, (_, i) => (
                    <div key={i}>{i + 1}</div>
                  ))}
                </div>
                <label htmlFor="code-editor" className="sr-only">
                  Your {KIND[problem.kind]} solution
                </label>
                <textarea
                  id="code-editor"
                  ref={editor}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={onKeyDown}
                  onScroll={(e) => gutter.current && (gutter.current.scrollTop = e.currentTarget.scrollTop)}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  wrap="off"
                  className="h-[22rem] min-w-0 flex-1 resize-none bg-transparent p-4 font-mono text-[13px] leading-[1.6] text-ink-50 caret-volt-400 outline-none"
                />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button onClick={() => go('run')} disabled={!!busy || !code.trim()} className="btn-ghost px-5 py-3">
                {busy === 'run' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Run examples
              </button>
              <button onClick={() => go('submit')} disabled={!!busy || !code.trim()} className="btn-primary px-6 py-3">
                {busy === 'submit' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Submit
              </button>
              <span className="font-mono text-[11px] text-ink-400">
                <span className="kbd">Ctrl</span> <span className="kbd">↵</span> runs the examples
              </span>
            </div>
            <div className="mt-5 space-y-4">
              {error && (
                <p role="alert" className="text-sm text-ember-400">
                  {error.message}
                </p>
              )}
              <Results out={out} kind={problem.kind} />

              {submitted?.evidence && (
                <motion.p initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl border border-volt-400/25 bg-volt-400/[0.07] px-5 py-4 text-sm text-volt-200">
                  Recorded in your knowledge graph: {submitted.evidence.skill} at {submitted.evidence.score}/10 from this problem.
                </motion.p>
              )}
              {submitted?.explanation && (
                <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5">
                  <p className="label text-ink-200">Explanation</p>
                  <Markdown text={submitted.explanation} />
                </div>
              )}
              {submitted?.status === 'passed' && (
                <button onClick={() => navigate('/practice/code')} className="btn-primary px-6 py-3">
                  Next problem <ChevronRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function CodePractice() {
  const { id } = useParams();
  return id ? <Workspace id={id} /> : <ProblemList />;
}
