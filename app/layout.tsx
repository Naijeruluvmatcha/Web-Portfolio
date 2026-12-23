import type { Metadata, Viewport } from "next";

import "./pagoda.css";

import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Nigel Kok | Cloud Engineering Portfolio",
  description:
    "Cloud Engineering undergraduate building resilient, automated infrastructure. Based in Kuala Lumpur.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preload" href="/pagoda/font/kode-mono.woff2" as="font" type="font/woff2" crossOrigin="" />
      </head>
      <body>{children}</body>
    </html>
  );
}
