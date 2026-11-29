export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'nexusdock-theme';
const THEME_CHANGE_EVENT = 'nexus:theme-change';

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function getThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

export function applyThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
  if (preference === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', preference);
  }
}

export function initThemePreference(): ThemePreference {
  const preference = getThemePreference();
  applyThemePreference(preference);
  return preference;
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, preference);
    }
  } catch {
    // 忽略无痕模式或存储受限时的持久化失败，仍立即更新当前视图主题。
  }
  applyThemePreference(preference);
  window.dispatchEvent(new CustomEvent<ThemePreference>(THEME_CHANGE_EVENT, { detail: preference }));
}

export function subscribeThemePreference(listener: (preference: ThemePreference) => void): () => void {
  const onChange = (event: Event) => {
    const custom = event as CustomEvent<ThemePreference>;
    listener(custom.detail ?? getThemePreference());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener(getThemePreference());
  };
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}
