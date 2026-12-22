import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";

/* The public site's header and footer. Shared by the landing page and the legal
   pages, so the company looks like one company from every entry point. There are
   only three links, so a phone gets the same menu as a laptop and nothing is
   hidden behind a button. */

const WRAP = "mx-auto max-w-[1320px] px-[max(6.5vw,24px)]";
const NAV_LINK =
  "inline-flex min-h-11 items-center text-base text-ink-900 underline-offset-[5px] hover:underline";

export function SiteHeader() {
  return (
    <header className="absolute inset-x-0 top-0 z-30">
      <div className={`${WRAP} flex flex-wrap items-center justify-between gap-x-6 pt-6`}>
        <Link
          to="/"
          aria-label="avora home"
          className="inline-flex min-h-11 items-center gap-3 font-[family-name:var(--font-serif)] text-[30px] leading-none text-ink-900"
        >
          <svg width="25" height="30" viewBox="0 0 25 30" aria-hidden className="text-brand-600">
            <path
              d="M2 28V13C2 8 7 4 12.5 1.5 18 4 23 8 23 13v15z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            />
          </svg>
          avora
        </Link>
        <nav aria-label="Site" className="flex gap-[clamp(18px,2.4vw,36px)]">
          <Link to="/#plan" className={NAV_LINK}>
            How it works
          </Link>
          <Link to="/#pricing" className={NAV_LINK}>
            Pricing
          </Link>
          <Link to="/login" className={NAV_LINK}>
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}

const FOOT_LINK =
  "inline-flex min-h-11 items-center underline underline-offset-4 hover:text-ink-900";

export function SiteFooter({ note }: Readonly<{ note?: string }>) {
  return (
    <footer className="relative z-[4] bg-canvas">
      <div
        className={`${WRAP} flex flex-wrap items-center justify-between gap-x-7 gap-y-1 py-7 text-[15px] text-ink-700`}
      >
        <span>
          © {SITE.copyrightYear} {SITE.legalName}, one place for a tutor's whole practice
        </span>
        <span className="flex flex-wrap gap-x-5">
          <Link to="/privacy" className={FOOT_LINK}>
            Privacy
          </Link>
          {SITE.contactEmail && (
            <a href={`mailto:${SITE.contactEmail}`} className={FOOT_LINK}>
              {SITE.contactEmail}
            </a>
          )}
        </span>
        {note && <span>{note}</span>}
      </div>
    </footer>
  );
}

/** A public page: header, content, footer, titled tab. */
export function PublicPage({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  useDocumentTitle(title);
  return (
    <div className="lp flex min-h-screen flex-col bg-canvas">
      <SiteHeader />
      <main className="flex-1 pt-24">{children}</main>
      <SiteFooter />
    </div>
  );
}
