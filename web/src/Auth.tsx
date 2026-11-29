import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, setCSRFToken } from './api/client';
import type {
  AuthLoginRequest,
  AuthStatusResponse,
  WebSessionResponse,
} from './api/generated';
import { errorMessage, safeReturnTo } from './authShared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ThemeToggle } from '@/components/ThemeToggle';

export function LoginPage() {
  const { t } = useTranslation();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const returnTo = safeReturnTo(params.get('return_to'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await api<AuthStatusResponse>('/v1/auth/status');
        if (!cancelled) setInitialized(status.initialized);
        if (!status.initialized) return;
        try {
          const current = await api<WebSessionResponse>('/v1/auth/session');
          if (current.session.csrf_token) setCSRFToken(current.session.csrf_token);
          window.location.replace(
            current.session.must_change_password
              ? `/change-password?return_to=${encodeURIComponent(returnTo)}`
              : returnTo,
          );
        } catch (sessionError) {
          if (!(sessionError instanceof ApiError) || sessionError.status !== 401) throw sessionError;
        }
      } catch (loadError) {
        if (!cancelled) setError(errorMessage(loadError));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [returnTo]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!initialized || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const payload: AuthLoginRequest = { username, password, remember_me: rememberMe };
      const result = await api<WebSessionResponse>('/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (result.session.csrf_token) setCSRFToken(result.session.csrf_token);
      setPassword('');
      window.location.assign(
        result.session.must_change_password
          ? `/change-password?return_to=${encodeURIComponent(returnTo)}`
          : returnTo,
      );
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center bg-background px-4 py-8">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <section className="w-full max-w-[420px] space-y-5" aria-label="NexusDock">
        <div className="flex items-center justify-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground shadow-xs"
          >
            N
          </span>
          <strong className="text-base font-semibold tracking-tight text-foreground">
            NexusDock
          </strong>
        </div>

        <Card className="gap-5 py-6">
          <CardHeader className="px-6">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                <LockKeyhole className="size-5" />
              </span>
              <div className="min-w-0">
                <CardTitle id="login-title" className="text-lg">
                  {t('Sign in to console')}
                </CardTitle>
                <CardDescription className="mt-1">
                  {t('Continue with your NexusDock administrator account')}
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="px-6">
            <form
              className="space-y-4"
              aria-labelledby="login-title"
              aria-busy={submitting}
              onSubmit={submit}
            >
              {params.get('changed') === '1' && (
                <Alert tone="success">
                  {t('Password updated. Please sign in again.')}
                </Alert>
              )}

              {initialized === false && (
                <Alert tone="danger">
                  {t('The administrator has not been initialized. Run the initialization command on the NexusDock host, then refresh.')}
                </Alert>
              )}

              {error && (
                <Alert id="login-error" tone="danger">
                  {error}
                </Alert>
              )}

              <div className="space-y-2">
                <Label htmlFor="login-username">{t('Username')}</Label>
                <Input
                  id="login-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'login-error' : undefined}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  disabled={submitting || initialized === false}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="login-password">{t('Password')}</Label>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'login-error' : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={submitting || initialized === false}
                  required
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <Label htmlFor="login-remember" className="cursor-pointer text-sm font-normal text-muted-foreground">
                  {t('Remember me for 30 days')}
                </Label>
                <Switch
                  id="login-remember"
                  checked={rememberMe}
                  onCheckedChange={setRememberMe}
                  disabled={submitting || initialized === false}
                />
              </div>

              <Button
                type="submit"
                className="h-10 w-full"
                aria-busy={submitting}
                disabled={submitting || initialized !== true || !username || !password}
              >
                {submitting ? (
                  <>
                    <RefreshCw className="spin size-4" />
                    {t('Verifying')}
                  </>
                ) : (
                  <>
                    {t('Enter Nexus')}
                    <ArrowRight className="size-4" />
                  </>
                )}
              </Button>

              <p
                id="login-help"
                className="border-t border-border pt-4 text-xs leading-5 text-muted-foreground"
              >
                {t('If you forget the password, use the administrator recovery command on the NexusDock host. Nexus does not provide a public recovery endpoint.')}
              </p>
            </form>
          </CardContent>
        </Card>

        <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0" />
          <span>{t('HttpOnly Session · SameSite Strict · CSRF protection')}</span>
        </div>
      </section>
    </main>
  );
}
