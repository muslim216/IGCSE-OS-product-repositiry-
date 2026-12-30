import { useEffect, useState } from "react";
import {
  useMutationState,
  useQueryClient,
  type MutationState,
  type QueryClient,
} from "@tanstack/react-query";
import { friendlyError } from "./errors";
import { LeftWhileSending, isAbort } from "./uploadRefused";

const UNSENT = "unsent-work";

type Work = { files: File[]; typed?: string };

/** When the work the server holds was sent: null for none held, undefined while
 *  that is not known. */
type HeldAt = string | null | undefined;

/** The page's own query for what the server holds, as far as is needed here. */
type HeldQuery = {
  isSuccess: boolean;
  data?: { submitted_at?: string | null } | null;
  dataUpdatedAt: number;
};

/** What was true when a send began, and when it ended. */
type Send = { before: HeldAt; began: number; ended: number };

/** How far a phone's clock may be from the server's. */
const CLOCKS_APART_MS = 60_000;

/** The same files, words and, on a past paper, date, tick and minutes. */
function sameWork(a: Work, b: Work) {
  const { files, ...rest } = a;
  const { files: others, ...otherRest } = b;
  return (
    files.length === others.length &&
    files.every((file, i) => file === others[i]) &&
    JSON.stringify(rest) === JSON.stringify(otherRest)
  );
}

/** A send whose connection went before an answer came (`upload` in
 *  `api/client.ts`): the one failure in which the work may have arrived. */
const answerLost = (state: MutationState) =>
  state.status === "error" && state.error instanceof TypeError;

/**
 * Whether a send that failed got there after all, so that what is on this page is
 * what the server holds.
 *
 * True only when it is certain. The page then lets the work go, and any doubt has
 * to keep it: keeping what was sent costs the student a second look, and letting
 * go of what was not costs them the work.
 */
function arrived(state: MutationState, work: Work, now: HeldAt) {
  if (!answerLost(state) || !now) return false;
  const send = state.context as Send | undefined;
  // Not known what was there before, so what is there now may be old.
  if (send?.before === undefined || now === send.before) return false;
  // Sent from another device, before this or after it.
  const at = Date.parse(now);
  if (at < send.began - CLOCKS_APART_MS || at > send.ended + CLOCKS_APART_MS) return false;
  // A page added since, or taken out, has not been sent.
  return sameWork(state.variables as Work, work);
}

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
 * Kept in the query cache rather than in the browser's storage: signing in
 * or out empties that cache (`AuthContext`), so on a shared phone the next
 * person never sees it, and nothing a child wrote is left on the device. The
 * cost is that reloading loses it, so the browser asks first
 * (`useAskBeforeLosingWork`).
 *
 * `query` is the page's own for what the server holds of this work.
 *
 * `kind` and `id` must not change while the page is up: key the page by its id,
 * or one piece of homework's answers would be shown on another.
 */
export function useUnsentWork<T extends Work>(
  kind: "homework" | "past-paper" | "mock",
  id: number,
  empty: () => T,
  query: HeldQuery,
) {
  const queryClient = useQueryClient();
  const held: HeldAt = query.isSuccess ? (query.data?.submitted_at ?? null) : undefined;
  const [work, setWork] = useState<T>(() => keptWork<T>(queryClient, kind, id) ?? empty());
  // Bumped when the work has gone, so a file picker keyed on it stops listing
  // the files: still showing them would read as "not sent yet".
  const [cleared, setCleared] = useState(0);

  function change(part: Partial<T>) {
    const next = { ...work, ...part };
    setWork(next);
    // Never dropped for being unused: five minutes on another screen, the
    // cache's own limit, is not a reason to lose an answer.
    queryClient.setQueryDefaults([UNSENT], { gcTime: Infinity });
    queryClient.setQueryData([UNSENT, kind, id], next);
  }

  /** Call once the server has it. Safe after the student has left the page. */
  function clear() {
    // Earlier tries are not dropped for being old (`sendAs`), so they go here.
    // Not the one still finishing: a page may be waiting on it.
    const cache = queryClient.getMutationCache();
    for (const send of cache.findAll({ mutationKey: sendKey, exact: true }))
      if (send.state.status !== "pending") cache.remove(send);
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
        setCleared((n) => n + 1);
      }),
    // `empty` is written inline by the pages, so it is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, kind, id],
  );

  const sendKey = [UNSENT, kind, id];
  /** What the server held before this send, if that is sure. An earlier send may be
      the one that turns up later, whatever became of it here. */
  function before(sent: T): HeldAt {
    const last = queryClient
      .getMutationCache()
      .findAll({ mutationKey: sendKey, exact: true })
      .map((send) => send.state)
      .reverse()
      .find((state) => state.status === "success" || state.status === "error");
    if (!last) return held;
    const earlier = last.context as Send;
    if (last.status === "success") return query.dataUpdatedAt >= earlier.ended ? held : undefined;
    // For the same work either will do. Changed work cannot tell which arrived.
    return sameWork(last.variables as Work, sent) ? earlier.before : undefined;
  }

  /** How a page sends this work. A failed send is kept for as long as the work
      is, or a student back after five minutes would find their photos and no word
      of why. And it is tried even when the browser thinks it is offline: waiting
      for a connection would leave the page sending, with nothing said. */
  const sendAs = {
    mutationKey: sendKey,
    gcTime: Infinity,
    networkMode: "always" as const,
    onMutate: (sent: T): Send => {
      const began = Date.now();
      return { before: before(sent), began, ended: began };
    },
    onSettled: (_data: unknown, _error: unknown, _sent: T, send: Send | undefined) => {
      if (send) send.ended = Date.now();
    },
  };

  // True on every page for this work, not only the one it was sent from: a
  // student who left while it was going and came back must not send it twice.
  // The page holds everything still meanwhile, so what is cleared at the end is
  // exactly what was sent.
  const sends = useMutationState({
    filters: { mutationKey: sendKey, exact: true },
    select: (send) => send.state,
  });
  const lastSend = sends.at(-1);
  const sending = lastSend?.status === "pending";
  // Read from the same place, so a send that fails after the student has left is
  // still explained on the page they come back to.
  const failure = lastSend?.status === "error" ? lastSend.error : null;
  const gotThere = !sending && sends.some((send) => arrived(send, work, held));
  useEffect(() => {
    if (gotThere) clear();
    // `clear` is new on every render and reads only what is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gotThere, queryClient, kind, id]);

  return {
    work,
    change,
    clear,
    unsent: hasWork(work),
    pickerKey: cleared,
    sendAs,
    sending,
    failure,
  };
}

/** What to say about a send that did not arrive, or null. A cancel is what the
    student asked for, and `UploadStatus` has already said so. */
export function sendProblem(failure: Error | null, fallback: string) {
  if (!failure || isAbort(failure)) return null;
  if (failure instanceof LeftWhileSending)
    return "This wasn't sent, because you left the page while it was going. Press the button to send it.";
  return friendlyError(failure, fallback);
}

function keptWork<T>(queryClient: QueryClient, kind: string, id: number) {
  return queryClient.getQueryData<T>([UNSENT, kind, id]);
}
