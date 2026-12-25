import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import SitMockPage from "../student/SitMockPage";
import SitPastPaperPage from "../student/SitPastPaperPage";
import SubmitHomeworkPage from "../student/SubmitHomeworkPage";
import { stubXhr } from "./fakeXhr";

/* A student who leaves before handing in finds their answer and photos where
   they left them. */

const NOT_SENT = {
  submission_id: null,
  status: "not_submitted",
  submitted_at: null,
  finalized_at: null,
  total: null,
  total_max: null,
  marks: [],
};

function answer(url: string): unknown {
  if (url.includes("/my-submission")) return url.includes("mocks") ? null : NOT_SENT;
  if (url.includes("/my-attempt")) return null;
  if (url.includes("/open")) return { seconds_remaining: null, overdue: false, duration: null };
  if (url.includes("/past-papers/")) return { id: 4, title: "June paper", has_paper: true };
  if (url.includes("/mocks/")) return { id: 4, title: "Mock 1", status: "published" };
  return [];
}

function start(path: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(JSON.stringify(answer(String(input))), { status: 200 }),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/away">Away</Link>
        <Link to={path}>Back to it</Link>
        <Link to="/student/homework/5">Other homework</Link>
        <Routes>
          <Route path="/away" element={<p>Another screen</p>} />
          <Route path="/student/homework/:assignmentId" element={<SubmitHomeworkPage />} />
          <Route path="/student/past-papers/:pastPaperId" element={<SitPastPaperPage />} />
          <Route path="/student/mocks/:mockId" element={<SitMockPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

const go = (name: string) => fireEvent.click(screen.getByRole("link", { name }));
const photos = () => screen.findByLabelText(/^(Photos or a scan of your answers|Your answers)$/);
const answerBox = () => screen.findByRole("textbox", { name: /type your answers/ });
const page = (name: string) => new File([name], name, { type: "application/pdf" });
const add = (input: HTMLElement, ...files: File[]) =>
  fireEvent.change(input, { target: { files } });

/** An upload that has left the phone and is waiting for the server. */
function slowServer() {
  let answerNow = () => {};
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {} as { onload?: () => void; onprogress?: (e: unknown) => void };
      status = 0;
      responseText = "";
      onload?: () => void;
      open = vi.fn();
      setRequestHeader = vi.fn();
      abort = vi.fn();
      send() {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 });
        this.upload.onload?.();
        answerNow = () => {
          this.status = 200;
          this.responseText = JSON.stringify(NOT_SENT);
          this.onload?.();
        };
      }
    },
  );
  return () => act(async () => answerNow());
}

afterEach(() => vi.unstubAllGlobals());

test.each([
  ["homework", "/student/homework/4"],
  ["a mock", "/student/mocks/4"],
])("a typed answer and photos for %s are there after leaving and coming back", async (_, path) => {
  start(path);
  add(await photos(), page("1.pdf"));
  add(await photos(), page("2.pdf"));
  fireEvent.change(await answerBox(), { target: { value: "Isotopes are atoms" } });

  go("Away");
  expect(screen.getByText("Another screen")).toBeInTheDocument();
  go("Back to it");

  expect(await answerBox()).toHaveValue("Isotopes are atoms");
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    expect.stringContaining("1.pdf"),
    expect.stringContaining("2.pdf"),
  ]);
});

test("a past paper's photos come back with what was said about them", async () => {
  start("/student/past-papers/4");
  add(await photos(), page("1.pdf"));
  fireEvent.change(screen.getByLabelText("When did you sit it?"), {
    target: { value: "2026-12-01" },
  });
  fireEvent.change(screen.getByLabelText(/How long did it take/), { target: { value: "75" } });
  fireEvent.click(screen.getByRole("checkbox"));

  go("Away");
  go("Back to it");

  await photos();
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  expect(screen.getByLabelText("When did you sit it?")).toHaveValue("2026-12-01");
  expect(screen.getByLabelText(/How long did it take/)).toHaveValue(75);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

test("what comes back is what is sent, every page in order", async () => {
  const sent = stubXhr(() => ({ status: 200, body: NOT_SENT }));
  start("/student/homework/4");
  add(await photos(), page("b.pdf"));
  add(await photos(), page("a.pdf"));
  go("Away");
  go("Back to it");
  await photos();

  fireEvent.click(screen.getByRole("button", { name: "Submit work" }));

  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0].form.getAll("files").map((f) => (f as File).name)).toEqual(["b.pdf", "a.pdf"]);
  // Gone once sent, here and on the next visit.
  await waitFor(() => expect(screen.queryByText("a.pdf")).not.toBeInTheDocument());
  go("Away");
  go("Back to it");
  await photos();
  expect(screen.queryByText("a.pdf")).not.toBeInTheDocument();
});

test("one homework's answer is never shown on another", async () => {
  start("/student/homework/4");
  fireEvent.change(await answerBox(), { target: { value: "For homework 4" } });

  go("Other homework");
  await waitFor(async () => expect(await answerBox()).toHaveValue(""));

  go("Back to it");
  await waitFor(async () => expect(await answerBox()).toHaveValue("For homework 4"));
});

test("the next person to sign in does not see it", async () => {
  const client = start("/student/homework/4");
  fireEvent.change(await answerBox(), { target: { value: "Mine" } });
  go("Away");

  client.clear(); // What AuthContext does on every sign-in and sign-out.
  go("Back to it");

  expect(await answerBox()).toHaveValue("");
});

test("coming back while it is still being sent does not leave it looking unsent", async () => {
  const serverAnswers = slowServer();
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
  await waitFor(() => expect(screen.getAllByText("Processing").length).toBeGreaterThan(0));
  go("Away");
  go("Back to it");
  await photos();
  expect(screen.getByText("1.pdf")).toBeInTheDocument();

  await serverAnswers();

  await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
});

test("words added while it was being sent are kept, because they were not in it", async () => {
  const serverAnswers = slowServer();
  start("/student/homework/4");
  fireEvent.change(await answerBox(), { target: { value: "First" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Submit/ })).toBeDisabled());
  fireEvent.change(await answerBox(), { target: { value: "First and more" } });

  await serverAnswers();

  await waitFor(() => expect(screen.getByRole("button", { name: "Submit work" })).toBeEnabled());
  expect(await answerBox()).toHaveValue("First and more");
});

test("reloading asks first, only while something is unsent", async () => {
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  start("/student/homework/4");
  const box = await answerBox();
  expect(asks()).toBe(false);

  fireEvent.change(box, { target: { value: "Isotopes" } });
  expect(asks()).toBe(true);

  fireEvent.change(box, { target: { value: " " } });
  expect(asks()).toBe(false);
});
