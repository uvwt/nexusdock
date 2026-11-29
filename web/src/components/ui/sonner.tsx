import { useEffect, useState } from 'react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import { getThemePreference, subscribeThemePreference, type ThemePreference } from '@/lib/theme';

function Toaster(props: ToasterProps) {
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference);

  useEffect(() => subscribeThemePreference(setTheme), []);

  return (
    <Sonner
      theme={theme}
      position="top-right"
      richColors
      toastOptions={{
        classNames: {
          toast: 'border border-border bg-card text-card-foreground shadow-lg',
          description: 'text-muted-foreground',
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
