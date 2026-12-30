import { MotionConfig } from "motion/react";
import type { Metadata, Viewport } from "next";
import { Geist_Mono, Instrument_Serif, Inter_Tight } from "next/font/google";
import type { ReactNode } from "react";
import "./base.css";
import "./pages.css";

const sans = Inter_Tight({ subsets: ["latin"], variable: "--font-sans" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: "italic", variable: "--font-serif" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: { default: "Night Shift Crew: AI that writes your ML tests, then tries to break them", template: "%s | Night Shift Crew" },
  description: "AI agents that write tests for Python and ML code overnight, then plant bugs to check whether those tests notice.",
};
export const viewport: Viewport = { themeColor: "#010516" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable} ${mono.variable}`}>
      <body><MotionConfig reducedMotion="user">{children}</MotionConfig></body>
    </html>
  );
}
