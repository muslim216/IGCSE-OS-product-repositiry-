import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/** How long Back keeps trying to reach the old place while the page's data is
 *  still arriving and the page is too short to scroll that far. */
const RESTORE_MS = 1500;

/**
 * Pages open at the top, and Back returns to where the reader was.
 *
 * A browser does both by itself for ordinary pages, but this app swaps its pages
 * without loading one, so a class opened from half way down Today opened half
 * way down too. Positions are kept for as long as the tab is open.
 *
 * Leaves alone a link to a place on a page (`#paper-9`), whose page scrolls
 * itself there, and a change of address that keeps the page (a filter).
 */
export function usePageScroll(): void {
  const { key, pathname, hash } = useLocation();
  const how = useNavigationType();
  const places = useRef(new Map<string, number>());
  const lastPath = useRef(pathname);
  // Whose place a scroll is. Set before anything moves the new page: the scroll
  // event for that arrives later, and must not be noted against the old one.
  const current = useRef(key);
  // While Back is being carried out, the page is moved by this code and may stop
  // short. That is not where the reader was, so it is not noted.
  const restoring = useRef(false);

  useEffect(() => {
    // Otherwise the browser also tries, before the page has its content.
    const before = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => {
      window.history.scrollRestoration = before;
    };
  }, []);

  useEffect(() => {
    const kept = places.current;
    const note = () => {
      if (!restoring.current) kept.set(current.current, window.scrollY);
    };
    window.addEventListener("scroll", note, { passive: true });
    return () => window.removeEventListener("scroll", note);
  }, []);

  useLayoutEffect(() => {
    current.current = key;
    const samePage = lastPath.current === pathname;
    lastPath.current = pathname;
    if (how !== "POP") {
      if (!samePage && !hash) window.scrollTo(0, 0);
      return;
    }
    const place = places.current.get(key);
    if (place === undefined) {
      // Not seen since the tab was loaded: the top, not wherever the last page was.
      if (!samePage && !hash) window.scrollTo(0, 0);
      return;
    }
    const until = performance.now() + RESTORE_MS;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      restoring.current = false;
    };
    const reach = () => {
      window.scrollTo(0, place);
      if (Math.abs(window.scrollY - place) > 1 && performance.now() < until)
        frame = requestAnimationFrame(reach);
      // A frame later, once the scroll event for this last move has been and gone.
      else frame = requestAnimationFrame(stop);
    };
    restoring.current = true;
    reach();
    // The reader's own scroll always wins.
    const taken = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    for (const event of taken) window.addEventListener(event, stop, { passive: true, once: true });
    return () => {
      stop();
      for (const event of taken) window.removeEventListener(event, stop);
    };
  }, [key, pathname, hash, how]);
}
