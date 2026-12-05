import type { Metadata, Viewport } from 'next';
import { Readex_Pro } from 'next/font/google';
import './globals.css';
import './ux-tooltips.css';
import './ux-actions-dialogs.css';
import './ux-v21.css';

const readexPro = Readex_Pro({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-readex-pro',
  display: 'swap',
});

const ANTI_FOUC_THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('mohasba-theme');if(t!=='dark'&&t!=='light'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.dataset.theme=t;var rawFs=localStorage.getItem('mohasba.font-scale.prefs');if(rawFs){var fs=JSON.parse(rawFs);if(fs&&typeof fs==='object'){var app=100;if(fs.appScale!==null&&fs.appScale!==undefined&&fs.appScale!==''){var nA=Number(fs.appScale);if(isFinite(nA)){app=Math.min(130,Math.max(90,Math.round(nA/5)*5));}}var wk=null;if(fs.weekScale!==null&&fs.weekScale!==undefined&&fs.weekScale!==''){var nW=Number(fs.weekScale);if(isFinite(nW)){wk=Math.min(160,Math.max(90,Math.round(nW/5)*5));}}document.documentElement.style.setProperty('--app-font-scale',String(app/100));document.documentElement.style.setProperty('--week-font-ratio',wk===null?'1':String(Number((wk/app).toFixed(4))));}}}catch(e){}})();`;

export const metadata: Metadata = {
  title: 'جدول المحاسبة',
  description: 'محاسبة يومية سريعة ومتابعة أسبوعية منضبطة تعمل بدون إنترنت.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'جدول المحاسبة',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: '#0F5257',
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ar"
      dir="rtl"
      className={readexPro.variable}
      suppressHydrationWarning
    >
      <head>
        <script
          dangerouslySetInnerHTML={{ __html: ANTI_FOUC_THEME_SCRIPT }}
        />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
