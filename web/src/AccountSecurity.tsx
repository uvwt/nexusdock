import { useEffect, useState } from 'react';
import {
  Clock3,
  KeyRound,
  Laptop,
  LogOut,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { api, clearCSRFToken, setCSRFToken } from './api/client';
import { formatTime } from './lib/time';
import type { WebSession, WebSessionListResponse, WebSessionResponse } from './api/generated';
import { errorMessage } from './authShared';
import { Alert } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

export default function AccountSecurity({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const [session, setSession] = useState<WebSession | null>(null);
  const [sessions, setSessions] = useState<WebSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState('');
  const [error, setError] = useState('');
  const [confirmLogoutOthers, setConfirmLogoutOthers] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<WebSession | null>(null);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [current, list] = await Promise.all([
        api<WebSessionResponse>('/v1/auth/session'),
        api<WebSessionListResponse>('/v1/auth/sessions'),
      ]);
      setSession(current.session);
      setSessions(list.items || []);
      if (current.session.csrf_token) setCSRFToken(current.session.csrf_token);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [refreshToken]);

  async function revoke(target: WebSession) {
    setActionBusy(`revoke:${target.id}`);
    setError('');
    try {
      await api(`/v1/auth/sessions/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      setRevokeTarget(null);
      toast.success(t('Session revoked'));
      await load();
    } catch (revokeError) {
      setError(errorMessage(revokeError));
    } finally {
      setActionBusy('');
    }
  }

  async function logoutOthers() {
    setActionBusy('logout-others');
    setError('');
    try {
      await api('/v1/auth/sessions/logout-others', { method: 'POST', body: '{}' });
      setConfirmLogoutOthers(false);
      toast.success(t('Other sessions signed out'));
      await load();
    } catch (logoutError) {
      setError(errorMessage(logoutError));
    } finally {
      setActionBusy('');
    }
  }

  async function logout() {
    setActionBusy('logout');
    setError('');
    try {
      await api('/v1/auth/logout', { method: 'POST', body: '{}' });
      clearCSRFToken();
      window.location.assign('/login');
    } catch (logoutError) {
      setError(errorMessage(logoutError));
      setActionBusy('');
    }
  }

  const otherSessionCount = sessions.filter((item) => !item.current).length;

  return (
    <Card className="gap-5 py-5">
      <CardHeader className="px-5">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
            <ShieldCheck className="size-4" />
          </span>
          <div className="min-w-0">
            <CardTitle className="text-base">{t('Account & sessions')}</CardTitle>
            <CardDescription className="mt-1">
              {t('Manage the current administrator session and signed-in clients')}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 px-5">
        {error && <Alert tone="danger">{error}</Alert>}

        <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/35 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
              {(session?.display_name || session?.username || 'A').charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-foreground">
                {session?.display_name || session?.username || 'Administrator'}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {session?.username || '—'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                window.location.assign('/change-password?return_to=%2Fui%2F%23settings%2Faccount')
              }
              disabled={Boolean(actionBusy)}
            >
              <KeyRound className="size-3.5" />
              {t('Change password')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void logout()}
              disabled={Boolean(actionBusy)}
            >
              <LogOut className="size-3.5" />
              {actionBusy === 'logout' ? t('Signing out…') : t('Sign out')}
            </Button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">{t('Active sessions')}</h3>
              <Badge variant="secondary">{t('{{count}} sessions', { count: sessions.length })}</Badge>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmLogoutOthers(true)}
              disabled={Boolean(actionBusy) || otherSessionCount === 0}
            >
              {actionBusy === 'logout-others' ? t('Signing out…') : t('Sign out other sessions')}
            </Button>
          </div>

          {loading ? (
            <div className="space-y-2.5">
              <Skeleton className="h-[74px] w-full rounded-xl" />
              <Skeleton className="h-[74px] w-full rounded-xl" />
            </div>
          ) : sessions.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title={t('No active sessions to display.')}
            />
          ) : (
            <div className="space-y-2.5">
              {sessions.map((item) => {
                const isMobile = /iOS|Android/.test(item.user_agent_summary);
                return (
                  <article
                    key={item.id}
                    className={
                      item.current
                        ? 'flex items-start gap-3 rounded-xl border border-primary/35 bg-primary/[0.03] p-3.5'
                        : 'flex items-start gap-3 rounded-xl border border-border bg-card p-3.5'
                    }
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-muted-foreground">
                      {isMobile ? <Smartphone className="size-4" /> : <Laptop className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="truncate text-sm font-medium text-foreground">
                          {item.user_agent_summary || t('Unknown client')}
                        </strong>
                        {item.current && <Badge variant="info">{t('Current')}</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {item.ip_prefix || t('Unknown network')} ·{' '}
                        {item.remember_me ? t('Remembered') : t('Browser session')}
                      </div>
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Clock3 className="size-3.5 shrink-0" />
                        <span>
                          {t('Last active {{time}}', {
                            time: formatTime(item.last_seen_at, { fallback: t('Unknown') }),
                          })}
                        </span>
                      </div>
                    </div>
                    {!item.current && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="shrink-0 text-muted-foreground hover:text-destructive"
                        title={t('Revoke session')}
                        aria-label={t('Revoke {{client}} session', {
                          client: item.user_agent_summary || t('Unknown client'),
                        })}
                        onClick={() => setRevokeTarget(item)}
                        disabled={Boolean(actionBusy)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </CardContent>

      <AlertDialog open={confirmLogoutOthers} onOpenChange={setConfirmLogoutOthers}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Sign out other sessions')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('All other signed-in browsers and devices will be signed out immediately. Your current session will remain active.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(actionBusy)}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={Boolean(actionBusy)}
              onClick={(event) => {
                event.preventDefault();
                void logoutOthers();
              }}
            >
              {actionBusy === 'logout-others' ? t('Signing out…') : t('Sign out other sessions')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open && !actionBusy) setRevokeTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Revoke session')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('The selected client ({{client}}) will be signed out immediately and must authenticate again.', {
                client: revokeTarget?.user_agent_summary || t('Unknown client'),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(actionBusy)}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={Boolean(actionBusy)}
              onClick={(event) => {
                event.preventDefault();
                if (revokeTarget) void revoke(revokeTarget);
              }}
            >
              {t('Revoke session')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
