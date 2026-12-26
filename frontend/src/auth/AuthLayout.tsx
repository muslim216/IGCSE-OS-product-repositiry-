import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AvoraLockup } from "../components/brand";
import { Arch, Simurgh } from "../components/drawings";
import { useDocumentTitle } from "../components/page";

/**
 * The frame for every sign-in and sign-up screen. On wide screens the
 * front page's doorway stands beside the form, with the Simurgh in flight and
 * the front page's own line about the whole practice; on a phone the form is
 * the whole page. One layout, so signing in, creating an account and
 * accepting an invite all feel like the same product.
 */
export function AuthLayout({
  title,
  documentTitle,
  subtitle,
  children,
  footer,
  joining = false,
}: {
  title: ReactNode;
  documentTitle: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** A student or parent on an invitation: they have no practice to run. */
  joining?: boolean;
}) {
  useDocumentTitle(documentTitle);
  // With no line in it, the panel is only a picture: nothing to announce.
  const Panel = joining ? "div" : "aside";
  return (
    <div className="grid min-h-screen bg-canvas lg:grid-cols-[1fr_minmax(0,34rem)] 2xl:grid-cols-2">
      <div className="flex flex-col px-6 py-6 sm:px-10">
        <Link to="/" aria-label="avora home" className="self-start">
          <AvoraLockup />
        </Link>
        <main className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm">
            <h1 className="text-[1.75rem] leading-tight text-ink-900">{title}</h1>
            {subtitle && <p className="mt-2 text-[15px] text-ink-500">{subtitle}</p>}
            <div className="mt-8">{children}</div>
            {footer && <div className="mt-6 text-sm text-ink-500">{footer}</div>}
          </div>
        </main>
        <p className="text-center text-xs text-ink-500">
          <Link to="/privacy" className="hover:text-ink-900 hover:underline">
            Privacy policy
          </Link>
        </p>
      </div>
      <Panel className="sticky top-0 hidden h-screen min-h-[36rem] items-center justify-center self-start pr-10 lg:flex 2xl:pr-0">
        <Arch className="h-[min(40rem,calc(100vh-5rem))] min-h-[32rem]">
          <Simurgh
            className={`absolute left-[26%] w-[48%] ${joining ? "top-[30%]" : "top-[18%]"}`}
          />
          {!joining && (
            <p className="absolute inset-x-[20%] top-[68%] text-balance text-center font-serif text-4xl leading-[1.08] text-ink-900">
              Everything your practice needs, in one place
            </p>
          )}
        </Arch>
      </Panel>
    </div>
  );
}

/** Small "or do this instead" line under a form. */
export function AuthAlt({ children }: { children: ReactNode }) {
  return <p className="leading-relaxed">{children}</p>;
}

export const authLink = "font-medium text-brand-600 hover:text-brand-700 hover:underline";
