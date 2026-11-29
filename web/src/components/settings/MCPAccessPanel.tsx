import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AppWindow, Cable, Check, Copy, Eye, EyeOff, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
import type { MCPAccessTokenResponse, MCPSettingsResponse, MCPSettingsUpdateRequest } from '../../api/generated';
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
  const [token, setToken] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [mcpAppsEnabled, setMCPAppsEnabled] = useState(true);
  const [savingApps, setSavingApps] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<'endpoint' | 'token' | ''>('');
  const [error, setError] = useState('');
  const endpoint = useMemo(() => new URL('/mcp', window.location.origin).toString(), []);

  async function load() {
    setLoading(true);
    try {
      const result = await api<MCPSettingsResponse>('/v1/settings/mcp');
      setToken(result.token);
      setMCPAppsEnabled(result.mcp_apps_enabled);
      setRevealed(false);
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

  async function copy(value: string, label: string, field: 'endpoint' | 'token') {
    try {
      await copyText(value, t);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField((current) => (current === field ? '' : current)), 1600);
      toast.success(t('{{label}} copied.', { label }));
    } catch (copyError) {
      setError(errorMessage(copyError, t));
    }
  }

  async function resetToken() {
    setResetting(true);
    setError('');
    try {
      const result = await api<MCPAccessTokenResponse>('/v1/settings/mcp-token/reset', { method: 'POST' });
      setToken(result.token);
      setRevealed(true);
      setResetOpen(false);
      toast.success(t('MCP Token reset. The previous token is no longer valid.'));
    } catch (resetError) {
      setResetOpen(false);
      setError(errorMessage(resetError, t));
    } finally {
      setResetting(false);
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
      setToken(result.token);
      setMCPAppsEnabled(result.mcp_apps_enabled);
      toast.success(enabled ? t('Chat cards enabled.') : t('Chat cards disabled.'));
    } catch (updateError) {
      setMCPAppsEnabled(previous);
      setError(errorMessage(updateError, t));
    } finally {
      setSavingApps(false);
    }
  }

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

          <div className="space-y-2">
            <Label htmlFor="mcp-access-token-input">Access Token</Label>
            {loading && !token ? (
              <Skeleton className="h-9 w-full" />
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  id="mcp-access-token-input"
                  type={revealed ? 'text' : 'password'}
                  readOnly
                  value={token}
                  placeholder={loading ? t('Loading…') : ''}
                  autoComplete="off"
                  aria-label="MCP Access Token"
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  onClick={() => setRevealed((value) => !value)}
                  disabled={!token}
                  aria-label={revealed ? t('Hide Token') : t('Show Token')}
                  title={revealed ? t('Hide Token') : t('Show Token')}
                >
                  {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copy(token, 'Token', 'token')}
                  disabled={!token}
                >
                  {copiedField === 'token' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {t('Copy')}
                </Button>
              </div>
            )}
          </div>
        </CardContent>

        <CardFooter className="flex flex-col items-start justify-between gap-3 border-t border-border/70 px-5 pt-4 sm:flex-row sm:items-center">
          <div className="space-y-1 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="font-medium text-foreground">Authorization</strong>
              <code className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground">
                Bearer {'<Access Token>'}
              </code>
            </div>
            <p>{t('Resetting immediately revokes the previous Token. OAuth clients are unaffected.')}</p>
          </div>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => setResetOpen(true)}
            disabled={loading || resetting}
            className="shrink-0"
          >
            <RotateCcw className="size-3.5" />
            {t('Reset Token')}
          </Button>
        </CardFooter>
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

      <AlertDialog open={resetOpen} onOpenChange={(open) => !resetting && setResetOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Reset MCP Token')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('The current Token will become invalid immediately. Clients using it must be reconfigured.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm leading-6 text-muted-foreground">
            {t('OAuth clients are unaffected. The new Token will be shown on this page after reset.')}
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetting}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={resetting}
              onClick={(event) => {
                event.preventDefault();
                void resetToken();
              }}
            >
              <RotateCcw className="size-4" />
              {resetting ? t('Resetting…') : t('Confirm reset')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
