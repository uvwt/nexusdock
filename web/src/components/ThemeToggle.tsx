import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  getThemePreference,
  setThemePreference,
  subscribeThemePreference,
  type ThemePreference,
} from '@/lib/theme';

export function ThemeToggle({ className }: { className?: string }) {
  const { t } = useTranslation();
  const [preference, setPreference] = useState<ThemePreference>(getThemePreference);

  useEffect(() => subscribeThemePreference(setPreference), []);

  const icon =
    preference === 'light' ? (
      <Sun className="size-4" />
    ) : preference === 'dark' ? (
      <Moon className="size-4" />
    ) : (
      <Monitor className="size-4" />
    );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className={className}
          title={t('Appearance')}
          aria-label={t('Switch appearance theme')}
        >
          {icon}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={preference}
          onValueChange={(value) => setThemePreference(value as ThemePreference)}
        >
          <DropdownMenuRadioItem value="system">{t('Follow system')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">{t('Light')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">{t('Dark')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
