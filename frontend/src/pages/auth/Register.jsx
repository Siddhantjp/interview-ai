import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AuthCard, Field, FormError, SubmitButton, fieldErrors } from '../../components/AuthCard';

export default function Register() {
  const { register } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    const local = {};
    if (form.password.length < 10) local.password = 'Use at least 10 characters';
    else if (!/[A-Za-z]/.test(form.password) || !/\d/.test(form.password)) {
      local.password = 'Include at least one letter and one number';
    }
    setErrors(local);
    if (Object.keys(local).length) return;

    setLoading(true);
    try {
      await register({ ...form, name: form.name.trim() || undefined });
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err.status === 422 ? '' : err.message);
      setLoading(false);
    }
  }

  return (
    <AuthCard
      title="Create your account"
      subtitle="Upload your resume, target a role, and practice until you're ready."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="link-draw text-volt-400 hover:text-volt-300">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={error} />
        <Field label="Name" id="name" autoComplete="name" value={form.name} onChange={set('name')} error={errors.name} />
        <Field label="Email" id="email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} error={errors.email} />
        <Field
          label="Password"
          id="password"
          type="password"
          autoComplete="new-password"
          required
          value={form.password}
          onChange={set('password')}
          error={errors.password}
          hint="At least 10 characters, with a letter and a number."
        />
        <SubmitButton loading={loading}>Create account</SubmitButton>
      </form>
    </AuthCard>
  );
}
