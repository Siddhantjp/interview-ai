import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import * as authApi from '../../api/authApi';
import { AuthCard, Field, FormError, SubmitButton, fieldErrors } from '../../components/AuthCard';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setErrors({});
    setLoading(true);
    try {
      await authApi.resetPassword(token, password);
      navigate('/login', { replace: true });
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err.status === 422 ? '' : err.message);
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <AuthCard title="Invalid reset link" footer={<Link to="/forgot-password" className="link-draw text-volt-400">Request a new link</Link>}>
        <p className="text-ink-400 text-sm">This password reset link is missing its token.</p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" subtitle="You'll be signed out on all devices.">
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError message={error} />
        <Field
          label="New password"
          id="password"
          type="password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          hint="At least 10 characters, with a letter and a number."
        />
        <SubmitButton loading={loading}>Update password</SubmitButton>
      </form>
    </AuthCard>
  );
}
