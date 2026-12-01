import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AppWindow, Cable, Check, Copy, Eye, EyeOff, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
import type {
  MCPAccessTokenResponse,
  MCPGrant,
  MCPGrantAccessRequest,
  MCPGrantRevokeResponse,
  MCPGrantUpdateResponse,
  MCPGrantsResponse,
  MCPSettingsResponse,
  MCPSettingsUpdateRequest,
} from '../../api/generated';
import { formatTime } from '../../lib/time';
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
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

type AccessLevel = MCPGrant['access_level'];
type CopyField = '' | 'endpoint' | 'full_token' | 'readonly_token';

function errorMessage(error: unknown, t: TFunction): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : t('Request failed');
}

async function copyText(value: string, t: TFunction): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error(t('The browser did not allow copying.'));
}

export default function MCPAccessPanel({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const [fullToken, setFullToken] = useState('');
  const [readOnlyToken, setReadOnlyToken] = useState('');
  const [fullRevealed, setFullRevealed] = useState(false);
  const [readOnlyRevealed, setReadOnlyRevealed] = useState(false);
  const [mcpAppsEnabled, setMCPAppsEnabled] = useState(true);
  const [grants, setGrants] = useState<MCPGrant[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingApps, setSavingApps] = useState(false);
  const [resetTarget, setResetTarget] = useState<AccessLevel | null>(null);
  const [resetting, setResetting] = useState(false);
  const [updatingGrantId, setUpdatingGrantId] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<MCPGrant | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [copiedField, setCopiedField] = useState<CopyField>('');
  const [error, setError] = useState('');
  const endpoint = useMemo(() => new URL('/mcp', window.location.origin).toString(), []);

  async function load() {
    setLoading(true);
    try {
      const [settingsResult, grantsResult] = await Promise.all([
        api<MCPSettingsResponse>('/v1/settings/mcp'),
        api<MCPGrantsResponse>('/v1/settings/mcp-grants'),
      ]);
      setFullToken(settingsResult.token);
      setReadOnlyToken(settingsResult.readonly_token);
      setMCPAppsEnabled(settingsResult.mcp_apps_enabled);
      setGrants(grantsResult.grants);
      setFullRevealed(false);
      setReadOnlyRevealed(false);
      setError('');
    } catch (loadError) {
      setError(errorMessage(loadError, t));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [refreshToken]);

  async function copy(value: string, label: string, field: CopyField) {
    try {
      await copyText(value, t);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField((current) => (current === field ? '' : current)), 1600);
      toast.success(t('{{label}} copied.', { label }));
    } catch (copyError) {
      setError(errorMessage(copyError, t));
    }
  }

  async function confirmResetToken() {
    if (!resetTarget) return;
    const target = resetTarget;
    setResetting(true);
    setError('');
    try {
      const path = target === 'readonly' ? '/v1/settings/mcp-readonly-token/reset' : '/v1/settings/mcp-token/reset';
      const result = await api<MCPAccessTokenResponse>(path, { method: 'POST' });
      if (target === 'readonly') {
        setReadOnlyToken(result.readonly_token || result.token);
        setReadOnlyRevealed(true);
        toast.success(t('Read-only Token reset. The previous token is no longer valid.'));
      } else {
        setFullToken(result.token);
        if (result.readonly_token) setReadOnlyToken(result.readonly_token);
        setFullRevealed(true);
        toast.success(t('Full access Token reset. The previous token is no longer valid.'));
      }
      setResetTarget(null);
    } catch (resetError) {
      setResetTarget(null);
      setError(errorMessage(resetError, t));
    } finally {
      setResetting(false);
    }
  }

  async function updateGrantAccess(grant: MCPGrant, accessLevel: AccessLevel) {
    if (grant.access_level === accessLevel || updatingGrantId) return;
    setUpdatingGrantId(grant.id);
    setError('');
    try {
      const payload: MCPGrantAccessRequest = { access_level: accessLevel };
      const result = await api<MCPGrantUpdateResponse>(`/v1/settings/mcp-grants/${encodeURIComponent(grant.id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      const updatedAt = new Date().toISOString();
      setGrants((current) =>
        current.map((item) =>
          item.id === grant.id ? { ...item, access_level: result.access_level, updated_at: updatedAt } : item,
        ),
      );
      const clientLabel = grant.client_name || t('MCP client');
      toast.success(
        result.access_level === 'readonly'
          ? t('Switched {{client}} to read only. Takes effect immediately.', { client: clientLabel })
          : t('Switched {{client}} to full access. Takes effect immediately.', { client: clientLabel }),
      );
    } catch (updateError) {
      setError(errorMessage(updateError, t));
    } finally {
      setUpdatingGrantId('');
    }
  }

  async function confirmRevokeGrant() {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevoking(true);
    setError('');
    try {
      await api<MCPGrantRevokeResponse>(`/v1/settings/mcp-grants/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      });
      setGrants((current) => current.filter((item) => item.id !== target.id));
      setRevokeTarget(null);
      toast.success(
        t('Authorization revoked for {{client}}.', { client: target.client_name || t('MCP client') }),
      );
    } catch (revokeError) {
      setRevokeTarget(null);
      setError(errorMessage(revokeError, t));
    } finally {
      setRevoking(false);
    }
  }

  async function updateMCPAppsEnabled(enabled: boolean) {
    const previous = mcpAppsEnabled;
    setMCPAppsEnabled(enabled);
    setSavingApps(true);
    setError('');
    try {
      const payload: MCPSettingsUpdateRequest = { mcp_apps_enabled: enabled };
      const result = await api<MCPSettingsResponse>('/v1/settings/mcp', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setFullToken(result.token);
      setReadOnlyToken(result.readonly_token);
      setMCPAppsEnabled(result.mcp_apps_enabled);
      toast.success(enabled ? t('Chat cards enabled.') : t('Chat cards disabled.'));
    } catch (updateError) {
      setMCPAppsEnabled(previous);
      setError(errorMessage(updateError, t));
    } finally {
      setSavingApps(false);
    }
  }

  const staticTokenRows: Array<{
    level: AccessLevel;
    inputId: string;
    title: string;
    badge: string;
    badgeVariant: 'secondary' | 'info';
    description: string;
    value: string;
    revealed: boolean;
    toggleReveal: () => void;
    copyField: CopyField;
  }> = [
    {
      level: 'full',
      inputId: 'mcp-full-token-input',
      title: t('Full access Token'),
      badge: t('Full access'),
      badgeVariant: 'secondary',
      description: t('Can call all MCP tools, including commands and file edits.'),
      value: fullToken,
      revealed: fullRevealed,
      toggleReveal: () => setFullRevealed((value) => !value),
      copyField: 'full_token',
    },
    {
      level: 'readonly',
      inputId: 'mcp-readonly-token-input',
      title: t('Read-only Token'),
      badge: t('Read only'),
      badgeVariant: 'info',
      description: t('Only read and inspection tools are visible and allowed; writes are rejected by the server.'),
      value: readOnlyToken,
      revealed: readOnlyRevealed,
      toggleReveal: () => setReadOnlyRevealed((value) => !value),
      copyField: 'readonly_token',
    },
  ];

  return (
    <section className="grid max-w-4xl gap-4">
      {error && <Alert tone="danger">{error}</Alert>}

      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
              <Cable className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base">{t('Connection information')}</CardTitle>
              <CardDescription className="mt-1">
                {t('The unified MCP endpoint for clients connecting to NexusDock.')}
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 px-5">
          <div className="space-y-2">
            <Label htmlFor="mcp-endpoint-input">{t('MCP endpoint')}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="mcp-endpoint-input"
                type="text"
                readOnly
                value={endpoint}
                aria-label={t('MCP endpoint')}
                className="font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copy(endpoint, t('MCP endpoint'), 'endpoint')}
              >
                {copiedField === 'endpoint' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {t('Copy')}
              </Button>
            </div>
          </div>

          <div className="grid gap-3">
            {staticTokenRows.map((row) => (
              <div
                key={row.level}
                className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Label htmlFor={row.inputId} className="text-sm font-medium text-foreground">
                      {row.title}
                    </Label>
                    <Badge variant={row.badgeVariant}>{row.badge}</Badge>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setResetTarget(row.level)}
                    disabled={loading || resetting}
                    className="h-7 gap-1.5 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    <RotateCcw className="size-3.5" />
                    {t('Reset')}
                  </Button>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">{row.description}</p>
                {loading && !row.value ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <div className="flex items-center gap-2">
                    <Input
                      id={row.inputId}
                      type={row.revealed ? 'text' : 'password'}
                      readOnly
                      value={row.value}
                      placeholder={loading ? t('Loading…') : ''}
                      autoComplete="off"
                      aria-label={row.title}
                      className="bg-background font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      onClick={row.toggleReveal}
                      disabled={!row.value}
                      aria-label={row.revealed ? t('Hide Token') : t('Show Token')}
                      title={row.revealed ? t('Hide Token') : t('Show Token')}
                    >
                      {row.revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copy(row.value, row.title, row.copyField)}
                      disabled={!row.value}
                    >
                      {copiedField === row.copyField ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {t('Copy')}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </CardContent>

        <CardFooter className="border-t border-border/70 px-5 pt-4">
          <div className="space-y-1 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="font-medium text-foreground">Authorization</strong>
              <code className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground">
                Bearer {'<Access Token>'}
              </code>
            </div>
            <p>
              {t(
                'Resetting one token only revokes that tier immediately. The other static token and OAuth clients are unaffected.',
              )}
            </p>
          </div>
        </CardFooter>
      </Card>

      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                <ShieldCheck className="size-4" />
              </span>
              <div className="min-w-0">
                <CardTitle className="text-base">{t('Authorized OAuth clients')}</CardTitle>
                <CardDescription className="mt-1">
                  {t(
                    'Manage MCP clients connected through OAuth. Switching access levels takes effect immediately without re-authorization.',
                  )}
                </CardDescription>
              </div>
            </div>
            <Badge variant="outline" className="shrink-0">
              {t('{{count}} active', { count: grants.length })}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="px-5">
          {loading && grants.length === 0 ? (
            <div className="space-y-2.5">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : grants.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs leading-5 text-muted-foreground">
              {t('No active OAuth clients yet. Clients authorized through /oauth/authorize will appear here.')}
            </div>
          ) : (
            <div className="space-y-2.5">
              {grants.map((grant) => {
                const clientLabel = grant.client_name || t('MCP client');
                const busy = updatingGrantId === grant.id || (revoking && revokeTarget?.id === grant.id);
                return (
                  <div
                    key={grant.id}
                    className="flex flex-col gap-3 rounded-lg border border-border bg-muted/25 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">{clientLabel}</span>
                        <Badge variant={grant.access_level === 'readonly' ? 'info' : 'secondary'}>
                          {grant.access_level === 'readonly' ? t('Read only') : t('Full access')}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                        <code className="font-mono text-[11px] text-muted-foreground">{grant.client_id}</code>
                        {(grant.updated_at || grant.created_at) && (
                          <span>
                            {t('Updated {{time}}', {
                              time: formatTime(grant.updated_at || grant.created_at, { compact: true }),
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <div
                        role="group"
                        aria-label={t('Access level for {{client}}', { client: clientLabel })}
                        className="inline-flex rounded-lg border border-border bg-muted/70 p-0.5"
                      >
                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={grant.access_level === 'full'}
                          onClick={() => void updateGrantAccess(grant, 'full')}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                            grant.access_level === 'full'
                              ? 'bg-background text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {t('Full access')}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={grant.access_level === 'readonly'}
                          onClick={() => void updateGrantAccess(grant, 'readonly')}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                            grant.access_level === 'readonly'
                              ? 'bg-background text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {t('Read only')}
                        </button>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => setRevokeTarget(grant)}
                        className="h-8 gap-1.5 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                        {t('Revoke')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
              <AppWindow className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base">{t('Chat cards')}</CardTitle>
              <CardDescription className="mt-1">
                {t('Control whether NexusDock publishes interactive chat cards to MCP clients.')}
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="px-5">
          <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3.5">
            <div className="space-y-1">
              <Label htmlFor="mcp-apps-enabled-switch" className="text-sm font-medium text-foreground">
                {t('Enable chat cards')}
              </Label>
              <p className="text-xs leading-5 text-muted-foreground">
                {t('Provide interactive chat cards to clients that support MCP Apps. Tool functionality is unaffected when disabled.')}
              </p>
            </div>
            <Switch
              id="mcp-apps-enabled-switch"
              checked={mcpAppsEnabled}
              onCheckedChange={(checked) => void updateMCPAppsEnabled(checked)}
              disabled={loading || savingApps}
              className="mt-0.5"
            />
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={resetTarget !== null} onOpenChange={(open) => !resetting && !open && setResetTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {resetTarget === 'readonly' ? t('Reset read-only Token') : t('Reset full access Token')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {resetTarget === 'readonly'
                ? t('The current read-only Token will become invalid immediately. Clients using it must be reconfigured.')
                : t('The current full access Token will become invalid immediately. Clients using it must be reconfigured.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm leading-6 text-muted-foreground">
            {t('The other static Token and OAuth clients are unaffected. The new Token will be shown on this page after reset.')}
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetting}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={resetting}
              onClick={(event) => {
                event.preventDefault();
                void confirmResetToken();
              }}
            >
              <RotateCcw className="size-4" />
              {resetting ? t('Resetting…') : t('Confirm reset')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={revokeTarget !== null} onOpenChange={(open) => !revoking && !open && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Revoke OAuth authorization')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('Existing tokens for {{client}} will stop working immediately and this client must authorize again.', {
                client: revokeTarget?.client_name || t('MCP client'),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={revoking}
              onClick={(event) => {
                event.preventDefault();
                void confirmRevokeGrant();
              }}
            >
              <Trash2 className="size-4" />
              {revoking ? t('Revoking…') : t('Confirm revoke')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
