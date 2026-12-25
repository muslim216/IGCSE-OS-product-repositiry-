import { useEffect, useState } from "react";
import { useIsMutating, useQueryClient, type QueryClient } from "@tanstack/react-query";

const UNSENT = "unsent-work";

type Work = { files: File[]; typed?: string };

/** Anything the student would have to do again. A date or a tick is not. */
function hasWork(work: Work | undefined) {
  return work !== undefined && (work.files.length > 0 || Boolean(work.typed?.trim()));
}

/** Asks before a reload or a closed tab loses kept work, whichever screen the
    student is on by then. Once, in `App`. */
export function useAskBeforeLosingWork() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      const kept = queryClient.getQueriesData<Work>({ queryKey: [UNSENT] });
      if (kept.some(([, work]) => hasWork(work))) e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [queryClient]);
}

/**
 * What a student has chosen and typed but not sent yet, still there when they
 * go to another screen and come back.
 *
 * Kept beside the query cache rather than in the browser's storage: signing in
 * or out empties that cache (`AuthContext`), so on a shared phone the next
 * person never sees it, and nothing a child wrote is left on the device. The
 * cost is that reloading loses it, so the browser asks first
 * (`useAskBeforeLosingWork`).
 *
 * `kind` and `id` must not change while the page is up: key the page by its id,
 * or one piece of homework's answers would be shown on another.
 */
export function useUnsentWork<T extends Work>(
  kind: "homework" | "past-paper" | "mock",
  id: number,
  empty: () => T,
) {
  const queryClient = useQueryClient();
  const [work, setWork] = useState<T>(() => keptWork<T>(queryClient, kind, id) ?? empty());
  // Bumped when the work has gone, so a file picker keyed on it stops listing
  // the files: still showing them would read as "not sent yet".
  const [sent, setSent] = useState(0);

  function change(part: Partial<T>) {
    const next = { ...work, ...part };
    setWork(next);
    // Never dropped for being unused: five minutes on another screen, the
    // cache's own limit, is not a reason to lose an answer. And kept as the very
    // object given, not a merged copy, which is how `clear` knows it again.
    queryClient.setQueryDefaults([UNSENT], { gcTime: Infinity, structuralSharing: false });
    queryClient.setQueryData([UNSENT, kind, id], next);
  }

  /** Call once the server has `sent`. Safe after the student has left the page.
      Anything added while it was on its way was not in it, so that stays. */
  function clear(sent: T) {
    if (keptWork<T>(queryClient, kind, id) !== sent) return;
    queryClient.removeQueries({ queryKey: [UNSENT, kind, id], exact: true });
  }

  // Followed through the cache rather than set in `clear`, because an upload
  // left to finish belongs to the page that started it. A student who has come
  // back since is on a new one, which must empty too.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        const [name, k, i] = event.query.queryKey;
        if (event.type !== "removed" || name !== UNSENT || k !== kind || i !== id) return;
        setWork(empty());
        setSent((n) => n + 1);
      }),
    // `empty` is written inline by the pages, so it is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, kind, id],
  );

  // Asked of every page for this work, not only this one: a student who left
  // while it was going and came back must not send it a second time.
  const sendKey = [UNSENT, kind, id];
  const sending = useIsMutating({ mutationKey: sendKey, exact: true }) > 0;

  return { work, change, clear, unsent: hasWork(work), pickerKey: sent, sendKey, sending };
}

function keptWork<T>(queryClient: QueryClient, kind: string, id: number) {
  return queryClient.getQueryData<T>([UNSENT, kind, id]);
}
