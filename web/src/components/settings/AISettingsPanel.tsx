import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Activity, DatabaseZap, Save, SearchCheck } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
import type {
  EmbeddingStatusResponse,
  RuntimeAIConnectionTestResponse,
  RuntimeAISettingsResponse,
  RuntimeAISettingsUpdateRequest,
  RuntimeAISettingsView,
  RuntimeSecretUpdate,
} from '../../api/generated';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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

type SecretForm = { value: string; clear: boolean };
type FormState = Pick<RuntimeAISettingsView, 'embedding'>;

function errorMessage(error: unknown, t: TFunction): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : t('Request failed');
}

function secretAction(secret: SecretForm): RuntimeSecretUpdate {
  if (secret.clear) return { action: 'clear' };
  if (secret.value.trim()) return { action: 'replace', value: secret.value.trim() };
  return { action: 'keep' };
}

export default function AISettingsPanel({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const [form, setForm] = useState<FormState | null>(null);
  const [embeddingSecret, setEmbeddingSecret] = useState<SecretForm>({ value: '', clear: false });
  const [embeddingStatus, setEmbeddingStatus] = useState<EmbeddingStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTest, setEmbeddingTest] = useState<RuntimeAIConnectionTestResponse | null>(null);
  const [error, setError] = useState('');

  async function refreshEmbeddingStatus(enabled = form?.embedding.enabled ?? false) {
    try {
      setEmbeddingStatus(await api<EmbeddingStatusResponse>('/v1/embeddings/status', { timeoutMs: 35_000 }));
    } catch (statusError) {
      setEmbeddingStatus({
        ok: false,
        enabled,
        configured: false,
        reachable: false,
        error: errorMessage(statusError, t),
      });
    }
  }

  async function load() {
    setLoading(true);
    try {
      const settingsResult = await api<RuntimeAISettingsResponse>('/v1/settings/ai');
      setForm({ embedding: settingsResult.settings.embedding });
      setEmbeddingSecret({ value: '', clear: false });
      setEmbeddingTest(null);
      setError('');
      void refreshEmbeddingStatus(settingsResult.settings.embedding.enabled);
    } catch (loadError) {
      setError(errorMessage(loadError, t));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [refreshToken]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setError('');
    try {
      const payload: RuntimeAISettingsUpdateRequest = {
        embedding: {
          enabled: form.embedding.enabled,
          endpoint: form.embedding.endpoint.trim(),
          model: form.embedding.model.trim(),
          timeout_seconds: form.embedding.timeout_seconds,
          api_key: secretAction(embeddingSecret),
        },
      };
      const result = await api<RuntimeAISettingsResponse>('/v1/settings/ai', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setForm({ embedding: result.settings.embedding });
      setEmbeddingSecret({ value: '', clear: false });
      setEmbeddingTest(null);
      toast.success(t('Configuration saved and applied. Nexus does not need to restart.'));
      void refreshEmbeddingStatus(result.settings.embedding.enabled);
    } catch (saveError) {
      setError(errorMessage(saveError, t));
    } finally {
      setSaving(false);
    }
  }

  async function reindex() {
    setReindexing(true);
    setError('');
    try {
      await api('/v1/embeddings/reindex', { method: 'POST', body: '{}', timeoutMs: 120_000 });
      await api('/v1/workflow-templates/reindex', { method: 'POST', timeoutMs: 120_000 });
      toast.success(t('Recall and Workflow vector indexes were rebuilt.'));
      void refreshEmbeddingStatus();
    } catch (reindexError) {
      setError(errorMessage(reindexError, t));
    } finally {
      setReindexing(false);
    }
  }

  async function testEmbeddingConnection() {
    setTestingEmbedding(true);
    setEmbeddingTest(null);
    try {
      const result = await api<RuntimeAIConnectionTestResponse>('/v1/settings/ai/test/embedding', {
        method: 'POST',
        timeoutMs: 310_000,
      });
      setEmbeddingTest(result);
    } catch (testError) {
      setEmbeddingTest({ ok: false, target: 'embedding', message: errorMessage(testError, t), latency_ms: 0 });
    } finally {
      setTestingEmbedding(false);
    }
  }

  if (!form) {
    return (
      <section className="grid max-w-3xl gap-4">
        {error ? (
          <Alert tone="danger">{error}</Alert>
        ) : (
          <Card className="gap-4 py-5">
            <CardHeader className="px-5">
              <div className="flex items-start gap-3">
                <Skeleton className="size-9 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3.5 w-72 max-w-full" />
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3 px-5">
              <Skeleton className="h-9 w-full" />
              <div className="grid gap-3 sm:grid-cols-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
              <Skeleton className="h-9 w-full" />
            </CardContent>
          </Card>
        )}
      </section>
    );
  }

  const statusVariant = embeddingStatus?.reachable === true
    ? 'success'
    : embeddingStatus?.enabled
      ? 'warning'
      : 'secondary';
  const embeddingState = embeddingStatus?.enabled
    ? (embeddingStatus.reachable ? t('Service available') : t('Service unreachable'))
    : t('Disabled');
  const embeddingMeta = embeddingStatus?.enabled
    ? (embeddingStatus.index
      ? t('Index {{count}} items · {{dimension}} dimensions', {
        count: embeddingStatus.index.count ?? 0,
        dimension: embeddingStatus.index.dimension ?? 0,
      })
      : t('Waiting for index status'))
    : t('Recall and Workflow are not using vector search');

  return (
    <section className="grid max-w-3xl gap-4">
      {error && <Alert tone="danger">{error}</Alert>}

      <form onSubmit={submit} className="grid gap-4">
        <Card className="gap-5 py-5">
          <CardHeader className="px-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                  <DatabaseZap className="size-4" />
                </span>
                <div className="min-w-0">
                  <CardTitle className="text-base">{t('Vector search')}</CardTitle>
                  <CardDescription className="mt-1">
                    {t('Shared by Recall semantic search and Workflow template matching, compatible with the OpenAI Embeddings API.')}
                  </CardDescription>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5 self-start rounded-lg border border-border bg-muted/35 px-3 py-2">
                <Switch
                  id="embedding-enabled-switch"
                  checked={form.embedding.enabled}
                  onCheckedChange={(checked) => setForm({
                    ...form,
                    embedding: { ...form.embedding, enabled: checked },
                  })}
                />
                <Label htmlFor="embedding-enabled-switch" className="text-xs font-medium">
                  {form.embedding.enabled ? t('Enabled') : t('Disabled')}
                </Label>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-muted/25 px-3.5 py-2.5 text-xs">
              <Badge variant={statusVariant}>{embeddingState}</Badge>
              <span className="text-muted-foreground">{embeddingMeta}</span>
            </div>
          </CardHeader>

          <CardContent className="space-y-4 px-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="embedding-endpoint">{t('Embeddings endpoint')}</Label>
                <Input
                  id="embedding-endpoint"
                  type="url"
                  required={form.embedding.enabled}
                  value={form.embedding.endpoint}
                  onChange={(event) => setForm({
                    ...form,
                    embedding: { ...form.embedding, endpoint: event.target.value },
                  })}
                  placeholder="http://embedding-service:8000/v1/embeddings"
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="embedding-model">{t('Embedding model')}</Label>
                <Input
                  id="embedding-model"
                  type="text"
                  required={form.embedding.enabled}
                  value={form.embedding.model}
                  onChange={(event) => setForm({
                    ...form,
                    embedding: { ...form.embedding, model: event.target.value },
                  })}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="embedding-timeout">{t('Request timeout (seconds)')}</Label>
                <Input
                  id="embedding-timeout"
                  type="number"
                  min={1}
                  max={300}
                  value={form.embedding.timeout_seconds}
                  onChange={(event) => setForm({
                    ...form,
                    embedding: { ...form.embedding, timeout_seconds: Number(event.target.value) },
                  })}
                />
              </div>

              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="embedding-api-key">
                  API Key {form.embedding.api_key_configured ? t('· Configured; leave blank to keep') : t('· Not configured')}
                </Label>
                <Input
                  id="embedding-api-key"
                  type="password"
                  autoComplete="new-password"
                  disabled={embeddingSecret.clear}
                  value={embeddingSecret.value}
                  onChange={(event) => setEmbeddingSecret({ value: event.target.value, clear: false })}
                  placeholder={form.embedding.api_key_configured ? '••••••••' : t('Local Embedding can leave this blank')}
                />
                {form.embedding.api_key_configured && (
                  <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={embeddingSecret.clear}
                      onChange={(event) => setEmbeddingSecret({ value: '', clear: event.target.checked })}
                      className="size-3.5 rounded border-input accent-primary"
                    />
                    <span>{t('Clear saved API Key')}</span>
                  </label>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-muted/25 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs leading-5 text-muted-foreground">
                {t('Rebuilding indexes regenerates vector data for Recall and Workflow.')}
              </p>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || saving || testingEmbedding}
                  onClick={() => void testEmbeddingConnection()}
                >
                  <Activity className="size-3.5" />
                  {testingEmbedding ? t('Testing…') : t('Test connection')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!form.embedding.enabled || reindexing || saving || testingEmbedding}
                  onClick={() => void reindex()}
                >
                  <SearchCheck className="size-3.5" />
                  {reindexing ? t('Rebuilding…') : t('Rebuild indexes')}
                </Button>
              </div>
            </div>

            {embeddingTest && (
              <Alert tone={embeddingTest.ok ? 'success' : 'danger'}>
                {embeddingTest.message}
                {embeddingTest.latency_ms > 0 ? ` · ${embeddingTest.latency_ms} ms` : ''}
              </Alert>
            )}
            {embeddingStatus?.error && <Alert tone="danger">{embeddingStatus.error}</Alert>}
          </CardContent>

          <CardFooter className="flex flex-col items-start justify-between gap-3 border-t border-border/70 px-5 pt-4 sm:flex-row sm:items-center">
            <span className="text-xs leading-5 text-muted-foreground">
              {t('API Keys only return a configured state; plaintext is never read back from the server.')}
            </span>
            <Button type="submit" disabled={loading || saving} className="shrink-0">
              <Save className="size-4" />
              {saving ? t('Saving…') : t('Save and apply')}
            </Button>
          </CardFooter>
        </Card>
      </form>
    </section>
  );
}
