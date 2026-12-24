import './globals.css';

import type { Metadata } from 'next';
import { Atkinson_Hyperlegible_Mono, Atkinson_Hyperlegible_Next } from 'next/font/google';
import type { ReactNode } from 'react';

// Drawn to keep 0/O and 1/l/I apart, which matters for IDs, amounts and keys.
// next/font downloads them at build time, so visitors never contact Google Fonts.
// Next.js has no metrics for either font, so it can't adjust a fallback to match.
const sans = Atkinson_Hyperlegible_Next({
  subsets: ['latin'],
  variable: '--font-atkinson',
  adjustFontFallback: false,
});
const mono = Atkinson_Hyperlegible_Mono({
  subsets: ['latin'],
  variable: '--font-atkinson-mono',
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  title: 'IngestIO — Document Extraction',
  description: 'Upload a PDF and extract structured data with IngestIO.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="bg-surface font-sans text-fg antialiased">{children}</body>
    </html>
  );
}
