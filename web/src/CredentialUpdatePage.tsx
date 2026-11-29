import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { KeyRound, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, clearCSRFToken, setCSRFToken } from './api/client';
import type { AuthCredentialUpdateRequest, WebSession, WebSessionResponse } from './api/generated';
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
import { ThemeToggle } from '@/components/ThemeToggle';

export default function CredentialUpdatePage() {
  const { t } = useTranslation();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const returnTo = safeReturnTo(params.get('return_to'));
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [session, setSession] = useState<WebSession | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api<WebSessionResponse>('/v1/auth/session')
      .then((result) => {
        setSession(result.session);
        if (result.session.csrf_token) setCSRFToken(result.session.csrf_token);
      })
      .catch(() => window.location.replace(`/login?return_to=${encodeURIComponent(returnTo)}`));
  }, [returnTo]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== confirm) {
      setError(t('The two new passwords do not match.'));
      return;
    }
    if (next.length < 12) {
      setError(t('The new password must be at least 12 characters.'));
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const payload: AuthCredentialUpdateRequest = { current, next };
      await api('/v1/auth/credential', { method: 'POST', body: JSON.stringify(payload) });
      clearCSRFToken();
      window.location.replace(`/login?changed=1&return_to=${encodeURIComponent(returnTo)}`);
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

      <section className="w-full max-w-[440px] space-y-5" aria-label="NexusDock">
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
                <KeyRound className="size-5" />
              </span>
              <div className="min-w-0">
                <CardTitle id="credential-title" className="text-lg">
                  {session?.must_change_password
                    ? t('First sign-in security update')
                    : t('Change administrator password')}
                </CardTitle>
                <CardDescription className="mt-1">
                  {t('All browser sessions will be signed out immediately after the update')}
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="px-6">
            <form
              className="space-y-4"
              aria-labelledby="credential-title"
              aria-busy={!session || submitting}
              onSubmit={submit}
            >
              {error && (
                <Alert id="credential-error" tone="danger">
                  {error}
                </Alert>
              )}

              <div className="space-y-2">
                <Label htmlFor="credential-current">{t('Current password')}</Label>
                <Input
                  id="credential-current"
                  name="current_password"
                  type="password"
                  autoComplete="current-password"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'credential-error' : undefined}
                  value={current}
                  onChange={(event) => setCurrent(event.target.value)}
                  disabled={submitting || !session}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="credential-next">{t('New password')}</Label>
                <Input
                  id="credential-next"
                  name="new_password"
                  type="password"
                  autoComplete="new-password"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'credential-policy credential-error' : 'credential-policy'}
                  value={next}
                  onChange={(event) => setNext(event.target.value)}
                  minLength={12}
                  disabled={submitting || !session}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="credential-confirm">{t('Confirm new password')}</Label>
                <Input
                  id="credential-confirm"
                  name="confirm_password"
                  type="password"
                  autoComplete="new-password"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'credential-policy credential-error' : 'credential-policy'}
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  minLength={12}
                  disabled={submitting || !session}
                  required
                />
              </div>

              <p id="credential-policy" className="text-xs leading-5 text-muted-foreground">
                {t('At least 12 characters; long passwords or passphrases generated by a password manager are supported.')}
              </p>

              <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                {!session?.must_change_password && (
                  <Button
                    type="button"
                    variant="outline"
                    className="sm:flex-1"
                    disabled={submitting}
                    onClick={() => window.location.assign(returnTo)}
                  >
                    {t('Cancel')}
                  </Button>
                )}
                <Button
                  type="submit"
                  className="h-10 sm:flex-1"
                  aria-busy={submitting}
                  disabled={submitting || !session || !current || !next || !confirm}
                >
                  {submitting && <RefreshCw className="spin size-4" />}
                  {submitting ? t('Updating…') : t('Update and sign in again')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
