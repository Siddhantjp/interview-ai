import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AUTH_NOTICE_KEY, useAuth } from '../../context/AuthContext';
import { AuthCard, Field, FormError, SubmitButton, fieldErrors } from '../../components/AuthCard';

export default function Login() {
  const { login } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);
  const [notice] = useState(() => {
    try {
      return sessionStorage.getItem(AUTH_NOTICE_KEY);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.removeItem(AUTH_NOTICE_KEY);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setErrors({});
    setLoading(true);
    try {
      await login(form); // PublicOnlyRoute redirects on success
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err.status === 422 ? '' : err.message);
      setLoading(false);
    }
  }

  return (
    <AuthCard
      title="Welcome back"
      subtitle="Sign in to continue your interview prep."
      footer={
        <>
          New here?{' '}
          <Link to="/register" className="link-draw text-volt-400 hover:text-volt-300">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {notice && (
          <p role="status" className="rounded-2xl border border-volt-400/30 bg-volt-400/[0.06] px-4 py-3 text-sm text-ink-100">
            {notice}
          </p>
        )}
        <FormError message={error} />
        <Field label="Email" id="email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} error={errors.email} />
        <Field label="Password" id="password" type="password" autoComplete="current-password" required value={form.password} onChange={set('password')} error={errors.password} />
        <div className="text-right -mt-1">
          <Link to="/forgot-password" className="text-xs text-ink-400 hover:text-white">
            Forgot password?
          </Link>
        </div>
        <SubmitButton loading={loading}>Sign in</SubmitButton>
      </form>
    </AuthCard>
  );
}
