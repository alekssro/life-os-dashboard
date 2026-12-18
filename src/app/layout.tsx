import { ThemeProvider } from '@/lib/theme';
import type { Metadata, Viewport } from 'next';
import { PWAInstallPrompt } from '@/components/PWAInstallPrompt';
import { SWRegistration } from '@/components/SWRegistration';
import { BackGestureProvider } from '@/components/BackGestureProvider';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  colorScheme: 'light dark',
};

export const metadata: Metadata = {
  title: 'Life OS | Personal Operations Dashboard',
  description: 'Personal Operations Dashboard, built for desktop, mobile, and e-paper tablets.',
  icons: {
    icon: '/icon.png',
    apple: '/apple-icon.png',
  },
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Life OS',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="warm">
      <head>
        <link rel="apple-touch-icon" href="/apple-icon.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="Life OS" />
        <meta name="theme-color" content="#FAF6F0" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#0F1115" media="(prefers-color-scheme: dark)" />
      </head>
      <body className="min-h-screen">
        <ThemeProvider>
          <BackGestureProvider>
            {children}
          </BackGestureProvider>
          <SWRegistration />
          <PWAInstallPrompt />
        </ThemeProvider>
      </body>
    </html>
  );
}
