import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Copy, Link2, Loader2 } from 'lucide-react';
import { createShare, listShares, revokeShare } from '../api/productApi';
import { EASE_OUT } from '../ui/motion';

/** Create, copy and withdraw private links to one report. The link is shown once: only a hash is kept. */
export default function SharePanel({ reportId }) {
  const [shares, setShares] = useState([]);
  const [days, setDays] = useState(14);
  const [includeName, setIncludeName] = useState(false);
  const [fresh, setFresh] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(() => listShares(reportId).then(setShares).catch(() => {}), [reportId]);
  useEffect(() => {
    load();
  }, [load]);

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await createShare({ report_id: reportId, days, include_name: includeName });
      setFresh({ ...s, url: `${window.location.origin}${s.path}` });
      setCopied(false);
      load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fresh.url);
      setCopied(true);
    } catch {
      setError({ message: 'Could not copy. Select the link and copy it by hand.' });
    }
  };
  const revoke = async (id) => {
    await revokeShare(id).catch((err) => setError(err));
    if (fresh?.id === id) setFresh(null);
    load();
  };
  const active = shares.filter((s) => s.status === 'active');

  return (
    <section className="relative overflow-hidden rounded-[28px] border border-white/10 bg-ink-900/70 p-7 md:p-10" aria-label="Share this report">
      <div className="grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <h2 className="flex items-center gap-3 font-display text-3xl font-semibold tracking-[-0.025em] text-white">
            <Link2 className="h-6 w-6 text-volt-400" aria-hidden="true" /> Share this report
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-ink-400">Anyone with the link can read this report, without an account. You can withdraw it at any time.</p>
        </div>
        <div className="flex flex-wrap items-end gap-5 lg:col-span-7 lg:justify-end">
          <label className="text-sm text-ink-300">
            <span className="label mb-2 block">Expires after</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="input w-auto py-2">
              {[1, 7, 14, 30, 90].map((d) => (
                <option key={d} value={d}>
                  {d} day{d === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2.5 text-sm text-ink-200">
            <input type="checkbox" checked={includeName} onChange={(e) => setIncludeName(e.target.checked)} className="h-4 w-4 accent-volt-400" /> Show my name
          </label>
          <button onClick={make} disabled={busy} className="btn-primary" data-cursor="Share">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Create link
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-5 text-sm text-ember-300">
          {error.message}
        </p>
      )}

      <AnimatePresence>
        {fresh && (
          <motion.div
            key={fresh.id}
            initial={{ opacity: 0, y: 24, clipPath: 'inset(0 100% 0 0 round 20px)' }}
            animate={{ opacity: 1, y: 0, clipPath: 'inset(0 0% 0 0 round 20px)' }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.7, ease: EASE_OUT }}
            className="mt-8 rounded-[20px] border border-volt-400/40 bg-volt-400/[0.06] p-5"
          >
            <p className="label text-volt-300">Copy it now: for your security it cannot be shown again.</p>
            <div className="mt-3 flex gap-2">
              <input readOnly value={fresh.url} aria-label="Private link" onFocus={(e) => e.target.select()} className="input min-w-0 flex-1 font-mono text-[12px]" />
              <button onClick={copy} className="btn-ghost shrink-0">
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {active.length > 0 && (
        <ul className="mt-8 border-t border-white/10">
          {active.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 py-3 text-sm text-ink-300">
              <span>
                Link created {new Date(s.created_at).toLocaleDateString()} · expires {new Date(s.expires_at).toLocaleDateString()} · {s.views} view{s.views === 1 ? '' : 's'}
                {s.include_name && ' · shows your name'}
              </span>
              <button onClick={() => revoke(s.id)} className="label link-draw shrink-0 text-ember-300 hover:text-ember-200">
                Withdraw
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
