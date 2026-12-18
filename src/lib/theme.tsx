'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';

export type ThemeType = 'system' | 'warm' | 'eink' | 'light' | 'dark';

const THEME_COLORS: Record<'warm' | 'eink' | 'light' | 'dark', string> = {
  warm: '#FAF6F0',
  eink: '#FFFFFF',
  light: '#F8FAFC',
  dark: '#0F1115',
};

function syncThemeColor(resolved: 'warm' | 'eink' | 'light' | 'dark') {
  if (typeof document === 'undefined') return;
  const metas = document.head.querySelectorAll('meta[name="theme-color"]');
  let target: HTMLMetaElement;
  if (metas.length > 0) {
    target = metas[0] as HTMLMetaElement;
    target.removeAttribute('media');
    for (let i = 1; i < metas.length; i++) {
      metas[i].remove();
    }
  } else {
    target = document.createElement('meta');
    target.setAttribute('name', 'theme-color');
    document.head.appendChild(target);
  }
  target.setAttribute('content', THEME_COLORS[resolved]);
  document.documentElement.style.colorScheme = resolved === 'dark' ? 'dark' : 'light';
}

interface ThemeContextType {
  theme: ThemeType;
  resolvedTheme: 'warm' | 'eink' | 'light' | 'dark';
  setTheme: (theme: ThemeType) => void;
  availableThemes: Array<{ id: ThemeType; label: string; desc: string }>;
}

const ThemeContext = createContext<ThemeContextType>({
  theme: 'warm',
  resolvedTheme: 'warm',
  setTheme: () => { },
  availableThemes: [],
});

export const availableThemes: Array<{ id: ThemeType; label: string; desc: string }> = [
  { id: 'system', label: 'System Default', desc: 'Warm Paper (light) / Midnight OLED (dark)' },
  { id: 'warm', label: 'Warm Paper', desc: 'Warm cream & terracotta' },
  { id: 'eink', label: 'E-Ink Tablet', desc: 'Pure high-contrast monochrome for Boox/Remarkable' },
  { id: 'light', label: 'Daylight', desc: 'Crisp minimal white for desktop & phone' },
  { id: 'dark', label: 'Midnight OLED', desc: 'Deep black for phone & evening use' },
];

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeType>('system');
  const [resolvedTheme, setResolvedTheme] = useState<'warm' | 'eink' | 'light' | 'dark'>('warm');

  const getSystemTheme = (): 'light' | 'dark' => {
    if (typeof window === 'undefined') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  };

  const resolveTheme = (t: ThemeType): 'warm' | 'eink' | 'light' | 'dark' => {
    if (t === 'system') {
      const systemTheme = getSystemTheme();
      return systemTheme === 'light' ? 'warm' : 'dark';
    }
    return t;
  };

  useEffect(() => {
    const saved = localStorage.getItem('lifeos_theme') as ThemeType | null;
    const initialTheme = saved && ['system', 'warm', 'eink', 'light', 'dark'].includes(saved) ? saved : 'system';
    const resolved = resolveTheme(initialTheme);
    setThemeState(initialTheme);
    setResolvedTheme(resolved);
    document.documentElement.dataset.theme = resolved;
    syncThemeColor(resolved);
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      if (theme === 'system') {
        const newResolved = resolveTheme('system');
        setResolvedTheme(newResolved);
        document.documentElement.dataset.theme = newResolved;
        syncThemeColor(newResolved);
      }
    };
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, [theme]);

  const setTheme = (newTheme: ThemeType) => {
    setThemeState(newTheme);
    localStorage.setItem('lifeos_theme', newTheme);
    const resolved = resolveTheme(newTheme);
    setResolvedTheme(resolved);
    document.documentElement.dataset.theme = resolved;
    syncThemeColor(resolved);
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme, availableThemes, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
