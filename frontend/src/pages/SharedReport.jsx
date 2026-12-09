import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { baseURL } from '../api/axiosInstance';
import { getSharedReport } from '../api/productApi';
import { Logo } from '../ui/instruments';
import { InView, Odometer, Title } from '../ui/motion';
import { Meter, Section, Spinner } from '../ui/page';

const bar = (s) => (s >= 7.5 ? 'bg-volt-400' : s >= 5 ? 'bg-gold-400' : 'bg-ember-400');
const tone = (s) => (s == null ? 'text-ink-300' : s >= 70 ? 'text-volt-400' : s >= 45 ? 'text-gold-400' : 'text-ember-400');

/** A report opened with its private link. Public: no account, no navigation into the app. */
export default function SharedReport() {
  const { token } = useParams();
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    getSharedReport(token)
      .then(setRes)
      .catch(() => setError(true));
  }, [token]);

  if (error) {
    return (
      <div className="mx-auto grid min-h-[70vh] max-w-3xl place-items-center text-center">
        <div>
          <p className="label">Private link</p>
          <h1 className="display-lg mt-6">This link is not available</h1>
          <p className="mt-5 text-[15px] text-ink-400">It may have expired or been withdrawn by its owner.</p>
        </div>
      </div>
    );
  }
  if (!res) return <Spinner label="Opening the report" className="justify-center" />;
  const r = res.data;
  const score = r.readiness.score;

  return (
    <div className="mx-auto max-w-[1200px] pb-20">
      <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-5">
        <Logo />
        <p className="label">Interview readiness report{r.candidate?.name ? ` for ${r.candidate.name}` : ''}</p>
      </div>

      <header className="grid items-end gap-10 py-14 lg:grid-cols-12 lg:py-20">
        <div className="lg:col-span-7">
          <Title as="h1" text={r.company ? `${r.role}|${r.company}` : r.role} className="display-lg max-w-[18ch] break-words" />
          <p className="mt-8 font-display text-3xl font-semibold tracking-[-0.025em] text-volt-400">{r.readiness.verdict_label}</p>
          <p className="mt-3 font-mono text-[11.5px] leading-relaxed text-ink-400">
            Confidence {r.readiness.confidence} · {r.readiness.verified_share}% backed by assessments · {new Date(r.generated_at).toLocaleDateString()}
          </p>
        </div>
        <div className="lg:col-span-5" role="img" aria-label={`Readiness ${score ?? 'not available'} out of 100`}>
          <p aria-hidden="true" className={`flex items-start font-display text-[clamp(7rem,18vw,14rem)] font-semibold leading-[0.8] tracking-[-0.05em] ${tone(score)}`}>
            {score == null ? 'n/a' : <Odometer value={score} delay={0.4} />}
            <span className="ml-3 mt-4 font-mono text-sm font-normal tracking-normal text-ink-400">/100</span>
          </p>
          <Meter value={score ?? 0} className="mt-6" delay={0.5} />
        </div>
      </header>

      <Section n="01" label="Summary">
        <p className="font-display text-[22px] font-medium leading-[1.4] tracking-[-0.01em] text-white md:text-[26px]">{r.narrative.summary}</p>
        <div className="mt-10 grid gap-10 sm:grid-cols-2">
          <List title="Strengths" items={r.narrative.strengths} accent="text-volt-400" />
          <List title="To work on" items={r.narrative.priorities} accent="text-ember-300" />
        </div>
      </Section>

      <Section n="02" label="Skills against the job">
        <ul className="border-t border-white/10">
          {r.requirements.map((q, i) => (
            <InView as="li" key={q.name} delay={Math.min(i, 10) * 0.04} className="grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-2 border-b border-white/10 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,240px)_64px]">
              <span className="text-[15px] text-white">
                {q.display}
                {q.importance === 'must_have' && <span className="text-ink-400"> · must-have</span>}
              </span>
              <Meter value={q.level ?? 0} max={10} tone={bar(q.level)} className="order-3 col-span-2 sm:order-none sm:col-span-1" label={`${q.display}: ${q.level ?? 'no evidence'}`} />
              <span className="text-right font-mono text-[13px] text-ink-200 tabular">{q.level == null ? 'no evidence' : `${q.level}/10`}</span>
            </InView>
          ))}
        </ul>
      </Section>

      <div className="flex flex-wrap items-center gap-5 border-t border-white/10 pt-10">
        <a href={`${baseURL}/public/reports/${encodeURIComponent(token)}/pdf`} className="btn-primary px-7 py-4" data-cursor="PDF">
          <Download className="h-4 w-4" /> Download PDF
        </a>
        <p className="text-[13px] text-ink-400">Shared privately by its owner. This link expires on {new Date(res.expires_at).toLocaleDateString()}.</p>
      </div>
    </div>
  );
}

function List({ title, items, accent }) {
  return (
    <div>
      <p className={`label mb-4 ${accent}`}>{title}</p>
      <ol className="space-y-3">
        {items.map((x, i) => (
          <li key={x} className="flex gap-4 text-[15px] leading-relaxed text-ink-200">
            <span className="pt-1 font-mono text-[11px] text-ink-400">{String(i + 1).padStart(2, '0')}</span>
            {x}
          </li>
        ))}
      </ol>
    </div>
  );
}
