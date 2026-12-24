import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useLogin, useMe } from '../../api/hooks/auth';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { TextInput } from '../../components/inputs';
import { usePageTitle } from '../../components/usePageTitle';
import styles from './LoginPage.module.css';
import { returnPath } from './redirect';

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
});

type LoginForm = z.infer<typeof schema>;

function loginFailure(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 401) return 'Email or password is incorrect.';
    if (error.status === 429) {
      return 'This account is locked after too many failed attempts. Try again in 15 minutes.';
    }
  }
  return errorMessage(error);
}

export function LoginPage() {
  usePageTitle('Sign in');
  const me = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  const location = useLocation();

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<LoginForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });
  const formError =
    login.isError && Object.keys(errors).length === 0 ? loginFailure(login.error) : null;

  // Already signed in (for example the login page was opened from a bookmark).
  if (me.data) return <Navigate to={returnPath(location.state, me.data.id)} replace />;

  function onValid(values: LoginForm) {
    login.mutate(values, {
      onSuccess: (user) => navigate(returnPath(location.state, user.id), { replace: true }),
      onError: (error) => applyFieldErrors(error, setError, ['email', 'password']),
    });
  }

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <p className={styles.brand}>kappa-desk</p>
        <h1 className={styles.title}>Sign in</h1>
        <p className={styles.lead}>
          Accounts are created by an administrator. Ask yours if you do not have one.
        </p>
        <form
          className={styles.form}
          noValidate
          onSubmit={(event) => void handleSubmit(onValid)(event)}
        >
          {formError !== null && (
            <Alert tone="error" role="alert">
              {formError}
            </Alert>
          )}
          <Field label="Email" error={errors.email?.message} required>
            {(control) => (
              <TextInput
                {...control}
                type="email"
                autoComplete="username"
                // The page has one purpose, so starting in its first field saves a keystroke.
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
                {...register('email')}
              />
            )}
          </Field>
          <Field label="Password" error={errors.password?.message} required>
            {(control) => (
              <TextInput
                {...control}
                type="password"
                autoComplete="current-password"
                {...register('password')}
              />
            )}
          </Field>
          <Button type="submit" variant="primary" loading={login.isPending}>
            Sign in
          </Button>
        </form>
      </div>
    </main>
  );
}
