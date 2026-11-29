import { useState } from 'react';
import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  getLocalePreference,
  setLocalePreference,
  type LocalePreference,
} from '../../i18n';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export default function LanguageSettingsPanel() {
  const { t } = useTranslation();
  const [preference, setPreference] = useState<LocalePreference>(getLocalePreference);

  async function changeLanguage(next: LocalePreference) {
    setPreference(next);
    await setLocalePreference(next);
  }

  return (
    <Card className="gap-4 py-5">
      <CardHeader className="px-5">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
            <Languages className="size-4" />
          </span>
          <div className="min-w-0">
            <CardTitle className="text-base">{t('Display language')}</CardTitle>
            <CardDescription className="mt-1">
              {t('Choose how NexusDock selects the interface language')}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 px-5">
        <div className="max-w-xs space-y-2">
          <Label htmlFor="interface-language-select">{t('Interface language')}</Label>
          <Select
            value={preference}
            onValueChange={(value) => void changeLanguage(value as LocalePreference)}
          >
            <SelectTrigger id="interface-language-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="system">{t('Follow system')}</SelectItem>
              <SelectItem value="zh-CN">{t('Simplified Chinese')}</SelectItem>
              <SelectItem value="en">{t('English')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t('Changes apply immediately. Follow system uses your browser language.')}
        </p>
      </CardContent>
    </Card>
  );
}
