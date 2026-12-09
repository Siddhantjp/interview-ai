import { useEffect, useRef, useState } from 'react';
import { Download, Loader2, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { exportAccount } from '../api/authApi';
import { ErrorNote, Page, Section } from '../ui/page';

const CONFIRM_WORD = 'DELETE';

function Row({ label, children }) {
  return (
    <div className="grid gap-1 border-b border-white/10 py-4 sm:grid-cols-12 sm:gap-6">
      <dt className="label sm:col-span-3">{label}</dt>
      <dd className="min-w-0 break-words text-[15px] text-white sm:col-span-9">{children}</dd>
    </div>
  );
}

function DownloadData() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await exportAccount();
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'interviewai-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('The download could not be prepared. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <p className="text-[15px] leading-relaxed text-ink-300">
        One JSON file with everything stored about you: your profile, resumes, job descriptions, answers, interviews and reports.
      </p>
      {error && <ErrorNote className="mt-5">{error}</ErrorNote>}
      <button type="button" onClick={download} disabled={busy} className="btn-ghost mt-6">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
        {busy ? 'Preparing…' : 'Download my data'}
      </button>
    </div>
  );
}

function DeleteAccount() {
  const { deleteAccount } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const passwordRef = useRef(null);
  useEffect(() => {
    if (open) passwordRef.current?.focus();
  }, [open]);

  const ready = password.length > 0 && word.trim() === CONFIRM_WORD && !busy;

  const cancel = () => {
    setOpen(false);
    setPassword('');
    setWord('');
    setError('');
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await deleteAccount(password); // on success you are signed out and sent to sign-in
    } catch (err) {
      setError(err.status === 401 ? 'That password is not right. Nothing was deleted.' : err.message);
      setBusy(false);
    }
  };

  return (
    <div className="max-w-2xl rounded-3xl border border-ember-400/25 bg-ember-500/[0.04] p-6 md:p-8">
      <h3 className="font-display text-2xl font-semibold tracking-tight text-white">Delete your account</h3>
      <p className="mt-3 text-[15px] leading-relaxed text-ink-300">
        This permanently deletes your account and everything in it: resumes, job descriptions, answers, interviews, reports and any
        shared report links. It cannot be undone. You may want to download your data first.
      </p>

      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="btn mt-6 border border-ember-400/40 text-ember-200 hover:border-ember-400/70">
          <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete my account…
        </button>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div>
            <label htmlFor="delete-password" className="mb-1.5 block text-sm text-ink-200">
              Your password
            </label>
            <input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              ref={passwordRef}
            />
          </div>
          <div>
            <label htmlFor="delete-confirm" className="mb-1.5 block text-sm text-ink-200">
              Type <span className="font-mono text-white">{CONFIRM_WORD}</span> to confirm
            </label>
            <input
              id="delete-confirm"
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="input font-mono"
              value={word}
              onChange={(e) => setWord(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={!ready}
              className="btn bg-ember-400 font-medium text-ink-950 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
              {busy ? 'Deleting…' : 'Permanently delete my account'}
            </button>
            <button type="button" onClick={cancel} disabled={busy} className="btn-ghost">
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function Account() {
  const { user } = useAuth();
  const joined = user?.createdAt ? new Date(user.createdAt).toLocaleDateString(undefined, { dateStyle: 'long' }) : null;

  return (
    <Page section="Account" title="Your *account*" titleClassName="display-lg" lede="Who you are signed in as, a copy of your data, and how to leave.">
      <Section n="01" label="Profile">
        <dl className="max-w-3xl border-t border-white/10">
          <Row label="Name">{user?.name || <span className="text-ink-400">Not set</span>}</Row>
          <Row label="Email">
            {user?.email}
            <span className={`ml-3 font-mono text-[11px] ${user?.emailVerified ? 'text-volt-400' : 'text-gold-400'}`}>
              {user?.emailVerified ? 'verified' : 'not verified'}
            </span>
          </Row>
          {joined && <Row label="Member since">{joined}</Row>}
        </dl>
      </Section>

      <Section n="02" label="Your data">
        <DownloadData />
      </Section>

      <Section n="03" label="Danger zone">
        <DeleteAccount />
      </Section>
    </Page>
  );
}
