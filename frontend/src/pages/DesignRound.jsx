import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, Info, Loader2, MinusCircle, RefreshCw, Send, XCircle } from 'lucide-react';
import { evaluateRound, getProblems, getRound, listRounds, startRound, submitRound, saveRound } from '../api/designApi';
import DiagramEditor, { DiagramCanvas } from '../components/DiagramEditor';
import { useSession } from '../context/SessionContext';
import { Page, Section, Spinner, ErrorNote, Meter } from '../ui/page';
import { EASE_OUT, InView, Odometer, Tilt, Title } from '../ui/motion';

const DIFF = {
  easy: 'text-volt-300 border-volt-400/30',
  medium: 'text-gold-300 border-gold-400/30',
  hard: 'text-ember-300 border-ember-400/30',
};
const Badge = ({ difficulty }) => (
  <span className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] ${DIFF[difficulty] || 'border-white/15 text-ink-300'}`}>{difficulty}</span>
);
const scoreBar = (s) => (s >= 7.5 ? 'bg-volt-400' : s >= 5 ? 'bg-gold-400' : 'bg-ember-400');
const fmt = (d) => (d ? new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function Bar({ label, value, hint }) {
  return (
    <div className="w-full">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="display-sm">{label}</span>
        <span className="font-mono text-sm text-white tabular">{value}/10</span>
      </div>
      <Meter value={value} max={10} tone={scoreBar(value)} label={`${label}: ${value} out of 10`} />
      {hint && <p className="mt-2 text-xs text-ink-400">{hint}</p>}
    </div>
  );
}

// ── List ────────────────────────────────────────────────────────────────────────

function Rounds() {
  const navigate = useNavigate();
  const { session } = useSession();
  const [problems, setProblems] = useState([]);
  const [rounds, setRounds] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    getProblems().then(setProblems).catch(setError);
    listRounds().then(setRounds).catch(setError);
  }, []);

  const begin = async (problem) => {
    setBusy(problem || 'auto');
    setError(null);
    try {
      const r = await startRound({ ...(session?.jdId && { jd_id: session.jdId }), ...(problem && { problem }) });
      navigate(`/design/${r.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };
  const title = (slug) => problems.find((p) => p.slug === slug)?.title ?? slug;

  return (
    <Page
      index="02"
      section="Practise"
      title="Design at|*scale.*"
      lede="Design a system the way you would in an interview: requirements, estimates, an architecture diagram, and the trade-offs. There is no timer, and your draft is saved as you go."
      aside={
        <div className="border-l-2 border-volt-400 pl-5">
          <p className="label">Start a round picked for you</p>
          <p className="mt-2 text-sm text-ink-300">The difficulty follows your target role and what your knowledge graph says about your system design so far.</p>
          <button onClick={() => begin(null)} disabled={!!busy} className="btn-primary mt-5 px-6 py-3" data-cursor="Begin">
            {busy === 'auto' ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Start <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      }
    >
      <ErrorNote className="mb-6">{error?.message}</ErrorNote>

      {rounds.length > 0 && (
        <Section n="01" label="Your rounds">
          <ul className="border-t hairline">
            {rounds.map((r, i) => (
              <InView as="li" key={r.id} y={14} delay={i * 0.04}>
                <button onClick={() => navigate(`/design/${r.id}`)} className="group grid w-full grid-cols-12 items-center gap-3 border-b hairline py-5 text-left transition-colors hover:bg-white/[0.02]">
                  <span className="col-span-12 min-w-0 sm:col-span-7">
                    <span className="block truncate font-display text-[clamp(1.2rem,2vw,1.7rem)] font-medium tracking-[-0.02em] text-white transition-transform duration-300 group-hover:translate-x-2">
                      {title(r.prompt_slug)}
                    </span>
                    <span className="mt-1 block font-mono text-[11px] text-ink-400">
                      {fmt(r.created_at)} · {r.status === 'draft' ? 'in progress' : r.status === 'submitted' ? 'waiting for review' : 'reviewed'}
                    </span>
                  </span>
                  <span className="col-span-12 flex items-center justify-between gap-4 sm:col-span-5 sm:justify-end">
                    <Badge difficulty={r.difficulty} />
                    {r.overall != null && <span className="font-display text-2xl font-semibold tracking-tight text-white">{r.overall}/10</span>}
                    <ChevronRight className="h-5 w-5 text-ink-400 transition-transform duration-300 group-hover:translate-x-1 group-hover:text-volt-400" aria-hidden="true" />
                  </span>
                </button>
              </InView>
            ))}
          </ul>
        </Section>
      )}

      <Section n={rounds.length > 0 ? '02' : '01'} label="Or choose a problem">
        <div className="grid gap-4 md:grid-cols-2">
          {problems.map((p, i) => (
            <InView key={p.slug} delay={i * 0.05}>
              <Tilt max={4} className="panel flex h-full flex-col gap-4 p-6">
                <div className="flex items-start justify-between gap-3">
                  <p className="display-sm">{p.title}</p>
                  <Badge difficulty={p.difficulty} />
                </div>
                <p className="flex-1 text-sm leading-relaxed text-ink-300">{p.statement}</p>
                <button onClick={() => begin(p.slug)} disabled={!!busy} className="btn-ghost self-start">
                  {busy === p.slug ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Start this problem <ChevronRight className="h-4 w-4" />
                </button>
              </Tilt>
            </InView>
          ))}
        </div>
      </Section>
    </Page>
  );
}

// ── Results ─────────────────────────────────────────────────────────────────────

const STATUS_ICON = {
  yes: <CheckCircle2 className="h-4 w-4 shrink-0 text-volt-400" aria-label="Covered" />,
  partial: <MinusCircle className="h-4 w-4 shrink-0 text-gold-400" aria-label="Partly covered" />,
  no: <XCircle className="h-4 w-4 shrink-0 text-ember-400" aria-label="Not covered" />,
};
const SEVERITY = {
  issue: 'border-ember-400/30 bg-ember-500/[0.06] text-ember-100',
  suggestion: 'border-gold-400/30 bg-gold-500/[0.06] text-gold-100',
  good: 'border-volt-400/30 bg-volt-400/[0.06] text-volt-100',
};

function Results({ round, onBack }) {
  const ev = round.evaluation;
  const highlight = useMemo(() => new Set(round.analysis.findings.filter((f) => f.severity === 'issue').flatMap((f) => f.nodes)), [round]);
  return (
    <div className="pt-4">
      <button onClick={onBack} className="link-draw mb-8 inline-flex items-center gap-1.5 text-sm text-ink-300 hover:text-white">
        <ArrowLeft className="h-4 w-4" /> All rounds
      </button>
      <header className="grid gap-10 pb-12 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-5" role="img" aria-label={`Overall ${round.overall} out of 10`}>
          <p className="label">
            <span className="text-volt-400">(review)</span> out of 10
          </p>
          <p className="mt-4 font-display text-[clamp(7rem,18vw,15rem)] font-semibold leading-[0.8] tracking-[-0.06em] text-white" aria-hidden="true">
            <Odometer value={round.overall} />
          </p>
        </div>
        <div className="space-y-4 lg:col-span-7">
          <p className="label">{round.prompt.title}</p>
          <Title text={ev.band.charAt(0).toUpperCase() + ev.band.slice(1)} className="display-lg" />
          <p className="max-w-2xl text-[16px] leading-relaxed text-ink-300">{ev.narrative.summary}</p>
          {ev.narrative.generated_by === 'rules' && (
            <p className="flex items-center gap-1 text-xs text-ink-400">
              <Info className="h-3 w-3" /> Written from your numbers; the AI writer was unavailable.
            </p>
          )}
        </div>
      </header>

      {round.graph_written && (
        <p className="mb-4 rounded-2xl border border-volt-400/25 bg-volt-400/[0.07] px-5 py-4 text-sm text-volt-200">
          Recorded in your knowledge graph: {ev.per_skill.map((s) => `${s.display} ${s.score}/10`).join(', ')}.
        </p>
      )}
      {ev.graph.insights.length > 0 && (
        <ul className="mb-4 space-y-1 rounded-2xl border border-mist-400/25 bg-mist-500/[0.06] px-5 py-4 text-sm text-mist-100">
          {ev.graph.insights.map((i) => (
            <li key={i.skill + i.type}>{i.message}</li>
          ))}
        </ul>
      )}

      <Section n="01" label="How each area scored" note="Select an area to see which points were covered. Scores are computed from the points covered, not typed in by the reviewer.">
        <div className="space-y-2">
          {ev.areas.map((a) => (
            <details key={a.key} className="group border-b hairline py-5">
              <summary className="flex cursor-pointer list-none items-center gap-4">
                <Bar label={a.label} value={a.score} hint={a.key === 'architecture' ? `70% what you wrote (${a.rubric_score}/10) and 30% your diagram (${a.diagram_score}/10)` : undefined} />
                <ChevronRight className="h-5 w-5 shrink-0 text-ink-400 transition-transform duration-300 group-open:rotate-90" aria-hidden="true" />
              </summary>
              <ul className="mt-5 space-y-3">
                {a.criteria.map((c) => (
                  <li key={c.id} className="flex gap-3 text-sm">
                    {STATUS_ICON[c.status]}
                    <div>
                      <p className="text-ink-200">{c.text}</p>
                      {c.evidence && <p className="mt-1 border-l-2 border-white/15 pl-3 text-xs text-ink-400">&ldquo;{c.evidence}&rdquo;</p>}
                      {c.unsupported && <p className="mt-1 text-xs text-gold-300">The reviewer claimed this but could not point to where you wrote it, so it was not counted.</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      </Section>

      <Section n="02" label="Your diagram" note={highlight.size > 0 ? 'Components outlined in red are involved in an issue below.' : undefined}>
        <DiagramCanvas diagram={round.diagram} highlight={highlight} />
        <ul className="mt-5 space-y-2">
          {round.analysis.findings.map((f, i) => (
            <InView as="li" key={f.id} y={10} delay={i * 0.05} className={`rounded-2xl border px-4 py-3 text-sm ${SEVERITY[f.severity]}`}>
              <span className="font-bold capitalize">{f.severity === 'good' ? 'Good' : f.severity}: </span>
              {f.message}
            </InView>
          ))}
        </ul>
      </Section>

      <Section n="03" label="Be ready for these next">
        <ol className="space-y-4">
          {ev.followups.map((q, i) => (
            <InView as="li" key={q} delay={i * 0.05} className="flex gap-4">
              <span className="font-mono text-[11px] text-volt-400">{String(i + 1).padStart(2, '0')}</span>
              <span className="text-[clamp(1.05rem,1.5vw,1.35rem)] leading-snug text-white">{q}</span>
            </InView>
          ))}
        </ol>
      </Section>

      <Section n="04" label="Notes">
        <div className="grid gap-8 sm:grid-cols-3">
          {[
            ['Strengths', ev.narrative.strengths, 'text-volt-300'],
            ['To improve', ev.narrative.improvements, 'text-gold-300'],
            ['Next steps', ev.narrative.next_steps, 'text-mist-300'],
          ].map(([t, items, tone]) => (
            <div key={t}>
              <p className={`label mb-3 ${tone}`}>{t}</p>
              <ul className="space-y-2 text-[14.5px] text-ink-200">
                {items.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}

// ── Workspace ───────────────────────────────────────────────────────────────────

const TABS = [
  { id: 'problem', label: 'Problem' },
  { id: 'requirements', label: 'Requirements', sections: ['requirements', 'estimates'] },
  { id: 'diagram', label: 'Diagram' },
  { id: 'api', label: 'API and data', sections: ['api', 'data_model'] },
  { id: 'scale', label: 'Scale and reliability', sections: ['scaling', 'reliability'] },
  { id: 'tradeoffs', label: 'Trade-offs', sections: ['tradeoffs'] },
];
const HELP = {
  requirements: 'What must the system do, and how well? Ask the questions you would ask an interviewer, state your assumptions, and say what you are leaving out.',
  estimates: 'Work out requests per second, storage and bandwidth from the numbers in the problem. Show the arithmetic.',
  api: 'The main operations, their inputs and outputs, and how clients call them.',
  data_model: 'The main entities, their keys, and what kind of store holds them and why.',
  scaling: 'What breaks first as load grows, and how you would scale it (caching, replicas, partitioning, queues).',
  reliability: 'What happens when a server, cache, queue or database fails? How is data kept safe and how do you recover?',
  tradeoffs: 'Alternatives you considered, why you chose what you chose, and what you would improve with more time.',
};

const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;

function Workspace({ id }) {
  const navigate = useNavigate();
  const [round, setRound] = useState(null);
  const [sections, setSections] = useState({});
  const [diagram, setDiagram] = useState({ nodes: [], edges: [] });
  const [tab, setTab] = useState('problem');
  const [save, setSave] = useState('saved');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const loaded = useRef(false);
  const timer = useRef(null);

  useEffect(() => {
    let live = true;
    getRound(id).then((r) => {
      if (!live) return;
      setRound(r);
      setSections(r.sections);
      setDiagram(r.diagram);
      loaded.current = true;
    }).catch((err) => live && setError(err));
    return () => { live = false; clearTimeout(timer.current); };
  }, [id]);

  const persist = useCallback((s, d) => {
    clearTimeout(timer.current);
    setSave('saving');
    timer.current = setTimeout(() => saveRound(id, { sections: s, diagram: d }).then(() => setSave('saved')).catch(() => setSave('error')), 1200);
  }, [id]);
  const editSection = (k, v) => { const next = { ...sections, [k]: v }; setSections(next); persist(next, diagram); };
  const editDiagram = (d) => { setDiagram(d); persist(sections, d); };

  const total = useMemo(() => Object.values(sections).reduce((n, s) => n + words(s), 0), [sections]);

  const submit = async (retry) => {
    setBusy('submit');
    setError(null);
    clearTimeout(timer.current);
    try {
      setRound(retry ? await evaluateRound(id) : await submitRound(id, { sections, diagram }));
    } catch (err) {
      setError(err);
      try { setRound(await getRound(id)); } catch { /* keep what we have */ }
    } finally {
      setBusy(null);
    }
  };

  if (error && !round) {
    return (
      <div className="mx-auto max-w-xl space-y-4 py-16">
        <ErrorNote>{error.message}</ErrorNote>
        <button onClick={() => navigate('/design')} className="btn-ghost">
          <ArrowLeft className="h-4 w-4" /> Back to rounds
        </button>
      </div>
    );
  }
  if (!round) return <Spinner label="Loading round" />;
  if (round.status === 'evaluated') return <Results round={round} onBack={() => navigate('/design')} />;

  const waiting = round.status === 'submitted';
  const limits = round.limits;
  const ready = total >= limits.min_words && diagram.nodes.length >= limits.min_components;
  const current = TABS.find((t) => t.id === tab);
  const wordPct = Math.min(100, (total / limits.min_words) * 100);
  const compPct = Math.min(100, (diagram.nodes.length / limits.min_components) * 100);

  return (
    <div className="pt-4">
      <button onClick={() => navigate('/design')} className="link-draw mb-8 inline-flex items-center gap-1.5 text-sm text-ink-300 hover:text-white">
        <ArrowLeft className="h-4 w-4" /> All rounds
      </button>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-4 flex items-center gap-3">
            <Badge difficulty={round.difficulty} />
            <span className="font-mono text-[11px] text-ink-400" aria-live="polite">
              {waiting ? 'Submitted' : save === 'saving' ? 'Saving…' : save === 'error' ? 'Could not save: keep this page open and try again' : 'Saved'}
            </span>
          </div>
          <Title text={round.prompt.title} className="display-lg max-w-[18ch]" />
        </div>
      </div>

      <div role="tablist" aria-label="Parts of your design" className="flex gap-1 overflow-x-auto border-b hairline">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`relative shrink-0 px-4 py-3 text-[14px] transition-colors ${tab === t.id ? 'text-white' : 'text-ink-400 hover:text-ink-100'}`}
          >
            {t.label}
            {tab === t.id && <motion.span layoutId="design-tab" className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-volt-400" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          </button>
        ))}
      </div>

      <motion.div key={tab} role="tabpanel" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE_OUT }} className="space-y-8 py-10">
        {tab === 'problem' && (
          <div className="grid gap-8 lg:grid-cols-12">
            <p className="text-[clamp(1.1rem,1.6vw,1.4rem)] leading-relaxed text-white lg:col-span-7">{round.prompt.statement}</p>
            <div className="lg:col-span-5">
              <p className="label mb-3">Scale</p>
              <ul className="space-y-2 text-[14.5px] text-ink-200">
                {round.prompt.scale.map((x) => (
                  <li key={x} className="flex gap-2">
                    <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-volt-400" aria-hidden="true" />
                    {x}
                  </li>
                ))}
              </ul>
              <p className="mt-6 font-mono text-[11px] text-ink-400">Work through the tabs in any order. There is no timer.</p>
            </div>
          </div>
        )}
        {current?.sections?.map((k) => (
          <div key={k} className="grid gap-4 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <label htmlFor={`sec-${k}`} className="display-sm block">
                {round.section_labels[k]}
              </label>
              <p id={`help-${k}`} className="mt-2 text-[13px] leading-relaxed text-ink-400">
                {HELP[k]}
              </p>
            </div>
            <textarea
              id={`sec-${k}`}
              aria-describedby={`help-${k}`}
              value={sections[k] || ''}
              maxLength={limits.section_chars}
              disabled={waiting}
              onChange={(e) => editSection(k, e.target.value)}
              className="input h-48 resize-y lg:col-span-8"
            />
          </div>
        ))}
        {tab === 'diagram' && (waiting ? <DiagramCanvas diagram={diagram} /> : <DiagramEditor value={diagram} onChange={editDiagram} limits={limits} />)}
      </motion.div>

      <div className="sticky bottom-24 z-10 rounded-[24px] border border-white/10 bg-ink-900/90 p-5 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] backdrop-blur-xl">
        <div className="grid gap-5 md:grid-cols-12 md:items-center">
          <div className="space-y-3 md:col-span-7">
            <div>
              <p className={`mb-1.5 text-[13px] ${total >= limits.min_words ? 'text-volt-300' : 'text-ink-300'}`}>
                Written: {total} words (at least {limits.min_words})
              </p>
              <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                <motion.div className={`h-full rounded-full ${wordPct >= 100 ? 'bg-volt-400' : 'bg-ink-300'}`} animate={{ width: `${wordPct}%` }} transition={{ duration: 0.4, ease: EASE_OUT }} />
              </div>
            </div>
            <div>
              <p className={`mb-1.5 text-[13px] ${diagram.nodes.length >= limits.min_components ? 'text-volt-300' : 'text-ink-300'}`}>
                Diagram: {diagram.nodes.length} components (at least {limits.min_components})
              </p>
              <div className="h-1 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                <motion.div className={`h-full rounded-full ${compPct >= 100 ? 'bg-volt-400' : 'bg-ink-300'}`} animate={{ width: `${compPct}%` }} transition={{ duration: 0.4, ease: EASE_OUT }} />
              </div>
            </div>
          </div>
          <div className="flex flex-col items-start gap-2 md:col-span-5 md:items-end">
            {waiting ? (
              <button onClick={() => submit(true)} disabled={!!busy} className="btn-primary px-6 py-3">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Get the review
              </button>
            ) : (
              <button onClick={() => submit(false)} disabled={!!busy || !ready} className="btn-primary px-6 py-3">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Submit for review
              </button>
            )}
            {!waiting && <p className="text-[11.5px] text-ink-400">After you submit you cannot edit this round. Start another to try again.</p>}
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-4 text-sm text-ember-400">
            {error.message}
            {waiting && ' Your work is saved; you can try the review again.'}
          </p>
        )}
        {busy && <p className="mt-3 text-xs text-ink-400">The reviewer is reading your answer and checking your diagram. This can take up to a minute.</p>}
      </div>
    </div>
  );
}

export default function DesignRound() {
  const { id } = useParams();
  return id ? <Workspace id={id} /> : <Rounds />;
}
