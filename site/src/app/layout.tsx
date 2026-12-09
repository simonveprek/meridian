import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Theme } from "@/components/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Meridian · One sentence moves the world", template: "%s · Meridian" },
  description: "Type what happens in the world. Meridian simulates ninety days of global trade on a 3D globe and tells you what it means for the thing you are waiting for.",
};

export const viewport: Viewport = { themeColor: "#060606", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <Theme>{children}</Theme>
      </body>
    </html>
  );
}
