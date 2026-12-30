import Link from "next/link";
import type { ReactNode } from "react";
import { MotionToggle } from "./MotionToggle";
import { TickField } from "./TickField";

export const REPO = "https://github.com/lakshyaa-cmd/night-shift-crew";
const PAGES = [
  ["/how-it-works", "How it works"],
  ["/lab", "Bug lab"],
  ["/nights", "Nights"],
] as const;

export function Moon({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path d="M14.500 2.500a10 10 0 1 0 7 13.600A8.200 8.200 0 0 1 14.500 2.500z" fill="currentColor" />
      <path d="m15.500 8.700 1.900 1.900 3.700-4" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

export function Shell({ theme, page, children }: { theme: "night" | "morning"; page?: string; children: ReactNode }) {
  return (
    <div className={`shell ${theme}`}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <Link className="brand" href="/" aria-label="Night Shift Crew, home"><Moon /><span>Night Shift Crew</span></Link>
        <nav aria-label="Main">
          {PAGES.map(([href, name]) => <Link key={href} href={href} aria-current={page === href ? "page" : undefined}>{name}</Link>)}
        </nav>
        <a className="github" href={REPO}>GitHub</a>
      </header>
      <main id="main">{children}</main>
      <footer className="night foot">
        <div className="wrap">
          <p>Open source under the MIT license.</p>
          <nav aria-label="Footer">
            {PAGES.map(([href, name]) => <Link key={href} href={href}>{name}</Link>)}
            <a href={REPO}>GitHub</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

/** The dark top of every inner page. */
export function PageHead({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <header className="page-head">
      <TickField reach={0.66} />
      <div className="wrap"><h1 className="glow">{title}</h1>{children}</div>
      <MotionToggle />
    </header>
  );
}
