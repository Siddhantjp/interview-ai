import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { getPrepareStatus, startPrepare } from '../api/testApi';

export const POLL_MS = 4000;

/**
 * Shows the background job that writes the user's next skill test ahead of time. Opening the page
 * starts one if needed (it is cheap when the questions already exist) and follows it until it ends.
 */
export default function PrepareBanner({ jdId, pollMs = POLL_MS }) {
  const [state, setState] = useState(null);
  const [sawWork, setSawWork] = useState(false);

  useEffect(() => {
    if (!jdId) return undefined;
    let cancelled = false;
    let timer;
    const follow = (s) => {
      if (cancelled) return;
      setState(s);
      if (s.status === 'queued' || s.status === 'running') {
        setSawWork(true);
        timer = setTimeout(() => getPrepareStatus(jdId).then(follow).catch(() => {}), pollMs);
      }
    };
    startPrepare(jdId).then(follow).catch(() => {});
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [jdId, pollMs]);

  if (!state) return null;
  const active = state.status === 'queued' || state.status === 'running';

  if (active) {
    return (
      <div role="status" className="relative w-full overflow-hidden rounded-2xl border border-volt-400/20 bg-volt-400/[0.04] p-5 text-sm text-ink-200">
        <div className="flex items-start gap-4">
          <span className="relative mt-1 grid h-3 w-3 shrink-0 place-items-center" aria-hidden="true">
            <span className="absolute inset-0 animate-ping-ring rounded-full bg-volt-400" />
            <span className="h-2 w-2 rounded-full bg-volt-400" />
          </span>
          <span className="flex-1 leading-relaxed">
            We are writing your skill test from the study material in the background ({state.progress}% done). You can start
            now, but it will take a few minutes to prepare; if you wait, it will open instantly.
          </span>
          <span className="hidden font-mono text-3xl leading-none text-volt-400 tabular sm:block" aria-hidden="true">
            {state.progress}%
          </span>
        </div>
        <div className="mt-4 h-[3px] overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          <div className="h-full rounded-full bg-volt-400 transition-[width] duration-700 ease-out" style={{ width: `${Math.max(4, state.progress)}%` }} />
        </div>
      </div>
    );
  }

  // Only worth saying when the user watched it happen.
  if (state.status === 'succeeded' && sawWork) {
    return (
      <div role="status" className="flex w-full items-center gap-3 rounded-2xl border border-volt-400/25 bg-volt-400/[0.06] p-5 text-sm text-volt-300">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        Your skill test is ready.
      </div>
    );
  }
  return null;
}
