import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { storeTokens } from "../api/client";
import type { SentWork } from "../api/homework";
import { PAGE_WAIT_MS } from "../student/SentWork";
import SubmitHomeworkPage from "../student/SubmitHomeworkPage";

/* A student looks back at what they sent. Nothing is asked for until they open
   it, pages come one at a time in order, a page that fails says so and can be
   tried again, and closing leaves nothing behind in the browser. */

const VIEW = {
  submission_id: 9 as number | null,
  status: "being_marked",
  submitted_at: "2026-12-24T10:05:00Z" as string | null,
  finalized_at: null,
  total: null as number | null,
  total_max: 5,
  marks: [],
};
const photo = (id: number) => ({ id, name: `photo-${id}.jpg`, mime: "image/jpeg" });

/** The server, as this page sees it. `files` waits until each is answered. */
let view: typeof VIEW;
let sent: SentWork | number;
let asked: string[];
let files: Map<number, { answer: (status: number) => void; signal: AbortSignal }>;
let released: string[];

beforeEach(() => {
  view = { ...VIEW };
  sent = { submission_id: 9, pages: [photo(1), photo(2), photo(3)], typed_answer: null };
  asked = [];
  files = new Map();
  released = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const file = /files\/(\d+)$/.exec(url);
      if (file) {
        asked.push(`file ${file[1]}`);
        return new Promise<Response>((resolve, reject) => {
          const signal = init!.signal!;
          signal.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
          files.set(Number(file[1]), {
            signal,
            answer: (status) => resolve(new Response(`bytes ${file[1]}`, { status })),
          });
        });
      }
      if (url.endsWith("/my-submission/pages")) {
        asked.push("list");
        return Promise.resolve(
          typeof sent === "number"
            ? new Response('{"detail":"no"}', { status: sent })
            : new Response(JSON.stringify(sent), { status: 200 }),
        );
      }
      if (url.endsWith("/my-submission")) asked.push("homework");
      return Promise.resolve(
        new Response(JSON.stringify(url.endsWith("/my-submission") ? view : []), { status: 200 }),
      );
    }),
  );
  let made = 0;
  // jsdom has neither.
  URL.createObjectURL = () => `blob:${++made}`;
  URL.revokeObjectURL = (url) => void released.push(url);
});

afterEach(() => {
  storeTokens(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let client: QueryClient;
function start() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/student/homework/4"]}>
        <Routes>
          <Route path="/student/homework/:assignmentId" element={<SubmitHomeworkPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const SEE = { name: "See what you sent" };
const see = async () => fireEvent.click(await screen.findByRole("button", SEE));
const answer = async (id: number, status = 200) => {
  await waitFor(() => expect(files.has(id)).toBe(true));
  await act(async () => files.get(id)!.answer(status));
};
const shown = () => screen.queryAllByRole("img").map((img) => img.getAttribute("alt"));
/** Reads the homework again, as polling or coming back to the tab does. */
const homeworkReadAgain = () =>
  act(() => client.refetchQueries({ queryKey: ["my-submission", 4], exact: true }));

test.each(["submitted", "being_marked", "marked"])(
  "work that is %s can be opened",
  async (status) => {
    view.status = status;
    start();
    await see();
    await answer(1);
    expect(await screen.findByAltText("Page 1 of 3 of your work")).toBeInTheDocument();
  },
);

test("work that was never sent has nothing to open", async () => {
  view = { ...VIEW, submission_id: null, status: "not_submitted", submitted_at: null };
  start();
  await screen.findByRole("button", { name: "Submit work" });
  expect(screen.queryByRole("button", SEE)).not.toBeInTheDocument();
});

test("nothing is asked for until it is opened", async () => {
  start();
  await screen.findByRole("button", SEE);
  expect(asked).toEqual(["homework"]);
  await see();
  await waitFor(() => expect(asked).toEqual(["homework", "list", "file 1"]));
});

test("pages come one at a time, in the order they were sent, past one that fails", async () => {
  start();
  await see();
  await waitFor(() => expect([...files.keys()]).toEqual([1]));
  await answer(1);
  await waitFor(() => expect([...files.keys()]).toEqual([1, 2]));
  await answer(2, 502);
  expect(await screen.findByRole("alert")).toHaveTextContent("Page 2 of 3 didn't load.");
  await answer(3);
  await waitFor(() =>
    expect(shown()).toEqual(["Page 1 of 3 of your work", "Page 3 of 3 of your work"]),
  );
  // Read out on their own, the links still say which page each one opens.
  expect(screen.getAllByRole("link", { name: /Full size/ }).map((a) => a.textContent)).toEqual([
    "Full size, Page 1 of 3, in a new tab",
    "Full size, Page 3 of 3, in a new tab",
  ]);
});

test("a page that failed can be tried again, on a fresh list", async () => {
  start();
  await see();
  await answer(1, 404);
  // Sent again from another phone: the old page numbers are gone.
  sent = { submission_id: 9, pages: [photo(8)], typed_answer: null };
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await answer(8);
  expect(await screen.findByAltText("Page 1 of 1 of your work")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("the same page is asked for again when nothing else changed", async () => {
  sent = { submission_id: 9, pages: [photo(1)], typed_answer: null };
  start();
  await see();
  await answer(1, 502);
  files.clear();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  // The button has gone, so a keyboard keeps its place on the page itself.
  expect(screen.getByRole("listitem", { name: "Page 1 of 1" })).toHaveFocus();
  await answer(1);
  expect(await screen.findByAltText("Page 1 of 1 of your work")).toBeInTheDocument();
});

test("a page that never arrives stops waiting and says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  start();
  await see();
  await waitFor(() => expect(files.has(1)).toBe(true));
  await act(() => vi.advanceTimersByTimeAsync(PAGE_WAIT_MS - 1000));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByRole("alert")).toHaveTextContent("Page 1 of 3 didn't load.");
  expect(files.has(2)).toBe(true);
});

test("a list that fails says so and can be tried again", async () => {
  sent = 500;
  start();
  await see();
  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load what you sent.");
  sent = { submission_id: 9, pages: [], typed_answer: "1. An isotope" };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(document.body).not.toHaveFocus();
  expect(await screen.findByText("1. An isotope")).toBeInTheDocument();
  // Still there once the list has arrived, on something that can hold it.
  expect(document.activeElement).toHaveTextContent("1. An isotope");
  expect(document.activeElement).toHaveAttribute("tabindex", "-1");
});

test("a sign-in that ran out is renewed before any page is asked for", async () => {
  storeTokens({ access_token: "old", token_type: "bearer" });
  const server = globalThis.fetch;
  const used: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        const fresh = { access_token: "new", token_type: "bearer" };
        return Promise.resolve(new Response(JSON.stringify(fresh), { status: 200 }));
      }
      const token = new Headers(init?.headers).get("Authorization");
      if (url.endsWith("/pages") && token === "Bearer old")
        return Promise.resolve(new Response("{}", { status: 401 }));
      if (url.includes("/files/")) used.push(token!);
      return server(input, init);
    }),
  );
  start();
  await see();
  await answer(1);
  expect(await screen.findByAltText("Page 1 of 3 of your work")).toBeInTheDocument();
  expect(used[0]).toBe("Bearer new");
});

test("work the tutor has set aside leaves the page on trying again", async () => {
  start();
  await screen.findByRole("button", SEE);
  sent = 404;
  view = { ...VIEW, submission_id: null, status: "not_submitted", submitted_at: null };
  await see();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Submit work" })).toBeInTheDocument();
  expect(screen.queryByText("We couldn't load what you sent.")).not.toBeInTheDocument();
});

test("typed words are shown as words, with no pages", async () => {
  sent = { submission_id: 9, pages: [], typed_answer: "1. <b>bold</b>\n2. two" };
  start();
  await see();
  const typed = await screen.findByText(/bold/);
  expect(typed.textContent).toBe("1. <b>bold</b>\n2. two");
  expect(typed.querySelector("b")).toBeNull();
  expect(screen.queryByText("There are no pages here.")).not.toBeInTheDocument();
});

test("a PDF opens from a link once it is here", async () => {
  sent = {
    submission_id: 9,
    pages: [{ id: 1, name: "work.pdf", mime: "application/pdf" }],
    typed_answer: null,
  };
  start();
  await see();
  expect(await screen.findByText("work.pdf")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /^Open PDF/ })).not.toBeInTheDocument();
  await answer(1);
  const link = await screen.findByRole("link", { name: /^Open PDF/ });
  expect(link).toHaveAttribute("href", "blob:1");
  expect(link).toHaveAttribute("target", "_blank");
  fireEvent.click(screen.getByRole("button", { name: "Hide what you sent" }));
  expect(released).toEqual(["blob:1"]);
});

test("closing lets go of what loaded and stops what had not", async () => {
  start();
  await see();
  await answer(1);
  await waitFor(() => expect(files.has(2)).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Hide what you sent" }));
  expect(released).toEqual(["blob:1"]);
  expect(files.get(2)!.signal.aborted).toBe(true);
  expect(shown()).toEqual([]);
  // Opened again, it asks again rather than trusting an old list.
  asked = [];
  await see();
  await waitFor(() => expect(asked).toEqual(["list", "file 1"]));
});

test("leaving the page lets go too", async () => {
  const page = start();
  await see();
  await answer(1);
  await waitFor(() => expect(shown()).toHaveLength(1));
  page.unmount();
  expect(released).toEqual(["blob:1"]);
});

test("a page that lands just after closing is let go as well", async () => {
  let land = (_: Blob) => {};
  const blob = vi
    .spyOn(Response.prototype, "blob")
    .mockReturnValue(new Promise<Blob>((resolve) => (land = resolve)));
  start();
  await see();
  await answer(1);
  await waitFor(() => expect(blob).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Hide what you sent" }));
  await act(async () => land(new Blob()));
  expect(released).toEqual(["blob:1"]);
});

test("it stays open, with nothing loaded twice, when the marks arrive", async () => {
  start();
  await see();
  await answer(1);
  await waitFor(() => expect(shown()).toHaveLength(1));
  view = { ...VIEW, status: "marked", total: 4 };
  await homeworkReadAgain();
  expect(await screen.findByText(/You scored/)).toBeInTheDocument();
  expect(shown()).toEqual(["Page 1 of 3 of your work"]);
  expect(asked.filter((a) => a === "file 1")).toHaveLength(1);
  expect(released).toEqual([]);
});

test("work sent again shows the new pages in place of the old", async () => {
  start();
  await see();
  await answer(1);
  await waitFor(() => expect(shown()).toHaveLength(1));
  view = { ...VIEW, submitted_at: "2026-12-25T10:05:00Z" };
  sent = { submission_id: 9, pages: [photo(8)], typed_answer: null };
  asked = [];
  await homeworkReadAgain();
  await answer(8);
  await waitFor(() => expect(shown()).toEqual(["Page 1 of 1 of your work"]));
  // The old list is never taken for the new work, even for a moment.
  expect(asked).toEqual(["homework", "list", "file 8"]);
  expect(released).toEqual(["blob:1"]);
});
