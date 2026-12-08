import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Menu, X } from "lucide-react";
import { AvoraGrain, AvoraLockup } from "../components/brand";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";

/* The public site's header and footer. Shared by the landing page, the legal
   pages and anything else a signed-out visitor can reach, so the company looks
   like one company from every entry point. */

/* The public pages' pill buttons: light fill with dark text, and a quiet outline.
   Colours are fixed because they sit on the dark public pages only. Press is a
   140ms scale, transform only, and is off under reduced motion. */
const PILL =
  "inline-flex shrink-0 items-center justify-center rounded-full font-medium transition-[transform,background-color,border-color] duration-150 motion-safe:active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c4b5fd]";
export const PILL_PRIMARY = `${PILL} h-12 bg-[#f4f4f5] px-6 text-[15px] text-[#0a0a0c] hover:bg-[#e4e4e7]`;
export const PILL_GHOST = `${PILL} h-12 border border-white/[0.14] bg-white/[0.06] px-6 text-[15px] text-ink-900 hover:bg-white/[0.1]`;
const PILL_SM = `${PILL} h-10 bg-[#f4f4f5] px-4 text-sm text-[#0a0a0c] hover:bg-[#e4e4e7]`;

const NAV: { href: string; label: string }[] = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#faq", label: "FAQ" },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-6 px-6">
        <Link to="/" aria-label="avora home">
          <AvoraLockup />
        </Link>
        <nav aria-label="Site" className="hidden items-center gap-7 text-sm md:flex">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="text-ink-700 transition-colors hover:text-ink-900"
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <Link
            to="/login"
            className="hidden min-h-11 items-center px-3 text-sm font-medium text-ink-700 transition-colors hover:text-ink-900 sm:inline-flex"
          >
            Sign in
          </Link>
          <Link to="/signup" className={`${PILL_SM} hidden sm:inline-flex`}>
            Start as a tutor
          </Link>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
            className="grid h-11 w-11 place-items-center rounded-md text-ink-700 hover:bg-surface-muted md:hidden"
          >
            {open ? (
              <X aria-hidden className="h-5 w-5" />
            ) : (
              <Menu aria-hidden className="h-5 w-5" />
            )}
          </button>
        </div>
      </div>
      {open && (
        <nav
          id="site-menu"
          aria-label="Site"
          className="border-t border-line bg-canvas px-6 py-4 md:hidden"
        >
          <ul className="space-y-1">
            {NAV.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className="block rounded-md px-2 py-2.5 text-ink-900 hover:bg-surface-muted"
                >
                  {item.label}
                </a>
              </li>
            ))}
            <li>
              <Link
                to="/login"
                className="block rounded-md px-2 py-2.5 text-ink-900 hover:bg-surface-muted"
              >
                Sign in
              </Link>
            </li>
          </ul>
          <Link to="/signup" className={`${PILL_SM} mt-3 w-full`}>
            Start as a tutor
          </Link>
        </nav>
      )}
    </header>
  );
}

const FOOTER: { heading: string; links: { to: string; label: string }[] }[] = [
  {
    heading: "Product",
    links: [
      { to: "/#how-it-works", label: "How it works" },
      { to: "/#faq", label: "FAQ" },
    ],
  },
  {
    heading: "Get started",
    links: [
      { to: "/signup", label: "Start as a tutor" },
      { to: "/login", label: "Sign in" },
    ],
  },
  {
    heading: "Legal",
    links: [{ to: "/privacy", label: "Privacy policy" }],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-canvas">
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-14 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <AvoraLockup />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink-500">
            Marking, readiness and reporting for IGCSE tutors, with the tutor in charge.
          </p>
          {SITE.contactEmail && (
            <a
              href={`mailto:${SITE.contactEmail}`}
              className="mt-4 inline-block text-sm text-brand-600 hover:underline"
            >
              {SITE.contactEmail}
            </a>
          )}
        </div>
        {FOOTER.map((col) => (
          <div key={col.heading}>
            <p className="avora-label">{col.heading}</p>
            <ul className="mt-4 space-y-2.5 text-sm">
              {col.links.map((l) => (
                <li key={l.label}>
                  {l.to.startsWith("/#") ? (
                    <a href={l.to} className="text-ink-700 transition-colors hover:text-ink-900">
                      {l.label}
                    </a>
                  ) : (
                    <Link to={l.to} className="text-ink-700 transition-colors hover:text-ink-900">
                      {l.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-6 py-5 text-xs text-ink-500">
          <span>
            © {SITE.copyrightYear} {SITE.legalName}. All rights reserved.
          </span>
          <span>Built for IGCSE tutors, their students and their families.</span>
        </div>
      </div>
    </footer>
  );
}

/** A public page: header, content, footer, titled tab. */
export function PublicPage({ title, children }: { title: string; children: ReactNode }) {
  useDocumentTitle(title);
  return (
    <div className="lp-dark flex min-h-screen flex-col bg-canvas">
      <AvoraGrain />
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
