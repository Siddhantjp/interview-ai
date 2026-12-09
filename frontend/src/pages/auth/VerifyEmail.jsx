import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import * as authApi from '../../api/authApi';
import { AuthCard } from '../../components/AuthCard';

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState(token ? 'loading' : 'error');
  const [message, setMessage] = useState(token ? '' : 'This verification link is missing its token.');
  const started = useRef(false); // tokens are single-use; StrictMode would otherwise call twice

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    authApi
      .verifyEmail(token)
      .then(() => setState('ok'))
      .catch((err) => {
        setMessage(err.message);
        setState('error');
      });
  }, [token]);

  return (
    <AuthCard title="Email verification" footer={<Link to="/" className="link-draw text-volt-400 hover:text-volt-300">Continue to the app</Link>}>
      {state === 'loading' && (
        <div className="flex items-center gap-3 text-ink-300">
          <Loader2 className="w-5 h-5 animate-spin" /> Verifying…
        </div>
      )}
      {state === 'ok' && (
        <div className="flex items-center gap-3 text-volt-300">
          <CheckCircle2 className="w-5 h-5" /> Your email is verified.
        </div>
      )}
      {state === 'error' && (
        <div className="flex items-center gap-3 text-ember-300">
          <XCircle className="w-5 h-5 shrink-0" /> {message}
        </div>
      )}
    </AuthCard>
  );
}
