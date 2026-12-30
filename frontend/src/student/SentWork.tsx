import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText } from "lucide-react";
import { fetchFileUrl, mySentWork, submissionFilePath, type SentPage } from "../api/homework";
import { Button, buttonClasses } from "../components/controls";
import { SectionSkeleton, Skeleton } from "../components/page";
import { SectionCard } from "../components/ui";

/** How long one page may take before the student is told it didn't load. */
export const PAGE_WAIT_MS = 60_000;
const LIST_WAIT_MS = 20_000;

/**
 * The student's own pages and typed answer, as they sent them. Closed at first,
 * and nothing is asked for until it is opened.
 *
 * `sentAt` names the hand-in: work sent again has a new time, so an old list is
 * never shown for it.
 */
export function SentWork({
  assignmentId,
  sentAt,
}: Readonly<{ assignmentId: number; sentAt: string | null }>) {
  const [open, setOpen] = useState(false);
  return (
    <SectionCard>
      <Button
        variant="secondary"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        {open ? "Hide what you sent" : "See what you sent"}
      </Button>
      {open && <Opened key={sentAt} assignmentId={assignmentId} sentAt={sentAt} />}
    </SectionCard>
  );
}

function Opened({
  assignmentId,
  sentAt,
}: Readonly<{ assignmentId: number; sentAt: string | null }>) {
  const queryClient = useQueryClient();
  const sent = useQuery({
    queryKey: ["my-submission", assignmentId, "pages", sentAt],
    queryFn: async ({ signal }) => {
      const stop = new AbortController();
      signal.addEventListener("abort", () => stop.abort());
      const timer = setTimeout(() => stop.abort(), LIST_WAIT_MS);
      try {
        return await mySentWork(assignmentId, stop.signal);
      } finally {
        clearTimeout(timer);
      }
    },
    // Forgotten on closing, so every opening asks again first. That also renews
    // a sign-in that ran out meanwhile, which loading a page cannot do itself.
    gcTime: 0,
  });

  // One page at a time, from the top. A whole class may look back at once, and
  // the server holds each file it is sending in memory.
  const [finished, setFinished] = useState<ReadonlySet<number>>(new Set());
  const finish = useCallback(
    (pageId: number) => setFinished((before) => new Set(before).add(pageId)),
    [],
  );

  // "Try again" goes away when pressed. The place it was in takes the focus, or a
  // keyboard or screen reader would be sent back to the top of the page.
  const place = useRef<HTMLDivElement>(null);

  const { refetch } = sent;
  /** The work may have been sent again elsewhere, or set aside by the tutor, so
      the page numbers and the homework itself are both asked for again. */
  const refresh = useCallback(async () => {
    void queryClient.invalidateQueries({ queryKey: ["my-submission", assignmentId], exact: true });
    await refetch();
  }, [queryClient, assignmentId, refetch]);

  if (!sent.data) {
    return (
      <div ref={place} tabIndex={-1} className="mt-5">
        {sent.isError && !sent.isFetching ? (
          <DidNotLoad
            words="We couldn't load what you sent."
            onRetry={() => {
              place.current?.focus();
              void refresh();
            }}
          />
        ) : (
          <SectionSkeleton label="Loading what you sent" />
        )}
      </div>
    );
  }

  const { submission_id, pages, typed_answer } = sent.data;
  return (
    <div ref={place} tabIndex={-1} className="mt-5 space-y-5">
      {typed_answer && (
        <div>
          <h2 className="avora-label">What you typed</h2>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-ink-900 [overflow-wrap:anywhere]">
            {typed_answer}
          </pre>
        </div>
      )}
      {pages.length > 0 && (
        <ol className="space-y-5">
          {pages.map((page, i) => (
            <Page
              key={page.id}
              path={submissionFilePath(submission_id, page.id)}
              page={page}
              label={`Page ${i + 1} of ${pages.length}`}
              start={pages.slice(0, i).every((earlier) => finished.has(earlier.id))}
              onFinished={finish}
              refresh={refresh}
            />
          ))}
        </ol>
      )}
      {pages.length === 0 && !typed_answer && (
        <p className="text-sm text-ink-500">There are no pages here.</p>
      )}
    </div>
  );
}

function Page({
  path,
  page,
  label,
  start,
  onFinished,
  refresh,
}: Readonly<{
  path: string;
  page: SentPage;
  label: string;
  /** Every page above has loaded or failed. */
  start: boolean;
  onFinished: (pageId: number) => void;
  /** Asks again for the list, before the page is tried again. */
  refresh: () => Promise<void>;
}>) {
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const place = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!start) return;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), PAGE_WAIT_MS);
    let closed = false;
    let made: string | null = null;
    fetchFileUrl(path, stop.signal)
      .then(
        (loaded) => {
          // Closed while it was arriving: the browser must not keep it.
          if (closed) return URL.revokeObjectURL(loaded);
          made = loaded;
          setUrl(loaded);
          onFinished(page.id);
        },
        () => {
          if (closed) return;
          setFailed(true);
          onFinished(page.id);
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      closed = true;
      stop.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, page.id, start, attempt, onFinished]);

  async function again() {
    place.current?.focus();
    setFailed(false);
    setUrl(null);
    await refresh();
    setAttempt((n) => n + 1);
  }

  const isPdf = page.mime === "application/pdf";
  return (
    <li ref={place} tabIndex={-1} aria-label={label}>
      {failed && <DidNotLoad words={`${label} didn't load.`} onRetry={() => void again()} />}
      {!failed && isPdf && <Pdf url={url} name={page.name} label={label} />}
      {!failed && !isPdf && <Photo url={url} label={label} onBroken={() => setFailed(true)} />}
    </li>
  );
}

/** The app's security policy allows a photo on the page but not a PDF, so a PDF
 *  opens on its own. It is loaded first and opened by a plain link: phones block
 *  a new tab that opens a moment after the tap. */
function Pdf({ url, name, label }: Readonly<{ url: string | null; name: string; label: string }>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line py-3">
      <span className="flex min-w-0 items-center gap-3">
        <FileText aria-hidden className="h-5 w-5 shrink-0 text-ink-500" />
        <span className="min-w-0 text-sm">
          <span className="block text-ink-900">{label}</span>
          <span className="block truncate text-ink-500">{name}</span>
        </span>
      </span>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className={buttonClasses("secondary", "sm")}>
          <ExternalLink aria-hidden className="h-4 w-4" />
          <span>Open PDF</span>
          <span className="sr-only">, {label}, in a new tab</span>
        </a>
      ) : (
        <span className="text-sm text-ink-500">Loading</span>
      )}
    </div>
  );
}

function Photo({
  url,
  label,
  onBroken,
}: Readonly<{ url: string | null; label: string; onBroken: () => void }>) {
  return (
    <figure>
      {url ? (
        <img
          src={url}
          alt={`${label} of your work`}
          decoding="async"
          onError={onBroken}
          className="block w-full border border-line"
        />
      ) : (
        <Skeleton className="h-72 w-full" />
      )}
      <figcaption className="mt-2 flex items-center justify-between gap-3 text-sm text-ink-500">
        {label}
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-600 hover:text-brand-700"
          >
            <span>Full size</span>
            <span className="sr-only">, {label}, in a new tab</span>
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          </a>
        )}
      </figcaption>
    </figure>
  );
}

function DidNotLoad({ words, onRetry }: Readonly<{ words: string; onRetry: () => void }>) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 border-y border-line py-3"
    >
      <p className="text-sm text-ink-700">{words}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
