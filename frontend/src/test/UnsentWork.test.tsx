import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";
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

/** From now on the server holds work sent at this time. */
function serverHolds(submitted_at: string) {
  const held = { ...NOT_SENT, submission_id: 9, status: "submitted", submitted_at };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const mine = url.includes("/my-submission") || url.includes("/my-attempt");
      return new Response(JSON.stringify(mine ? held : answer(url)), { status: 200 });
    }),
  );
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

/** An upload that has left the phone, all of it or half, and is waiting. */
function slowServer({ status = 200, sent = 1 } = {}) {
  let answerNow = () => {};
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {} as { onload?: () => void; onprogress?: (e: unknown) => void };
      status = 0;
      responseText = "";
      onload?: () => void;
      onabort?: () => void;
      open = vi.fn();
      setRequestHeader = vi.fn();
      abort() {
        this.onabort?.();
      }
      send() {
        this.upload.onprogress?.({ lengthComputable: true, loaded: sent, total: 1 });
        if (sent === 1) this.upload.onload?.();
        answerNow = () => {
          this.status = status;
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

test.each([
  ["homework", "/student/homework/4", "Submit work"],
  ["a mock", "/student/mocks/4", "Hand in"],
  ["a past paper", "/student/past-papers/4", "Hand in"],
])(
  "%s sent without leaving the page is gone, however many changes came first",
  async (_, path, button) => {
    const sent = stubXhr(() => ({ status: 200, body: NOT_SENT }));
    start(path);
    add(await photos(), page("1.pdf"));
    add(await photos(), page("2.pdf"));
    add(await photos(), page("3.pdf"));

    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: button }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].form.getAll("files").map((f) => (f as File).name)).toEqual([
      "1.pdf",
      "2.pdf",
      "3.pdf",
    ]);
    await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: button })).toBeDisabled();
    go("Away");
    go("Back to it");
    await photos();
    expect(screen.queryByText("1.pdf")).not.toBeInTheDocument();
  },
);

test.each([
  ["homework", "/student/homework/4", "Submit work"],
  ["a mock", "/student/mocks/4", "Hand in"],
  ["a past paper", "/student/past-papers/4", "Hand in"],
])("%s that could not be sent is still there after leaving", async (_, path, button) => {
  stubXhr(() => ({ status: 500, body: { detail: "Down" } }));
  start(path);
  add(await photos(), page("1.pdf"));
  add(await photos(), page("2.pdf"));
  await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: button }));
  await screen.findByRole("alert");

  go("Away");
  go("Back to it");

  await photos();
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  expect(screen.getByText("2.pdf")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong on our side");
});

test.each([
  ["homework", "/student/homework/4", "Submit work"],
  ["a mock", "/student/mocks/4", "Hand in"],
  ["a past paper", "/student/past-papers/4", "Hand in"],
])("%s that fails after leaving says so on the way back", async (_, path, button) => {
  const serverAnswers = slowServer({ status: 500 });
  start(path);
  add(await photos(), page("1.pdf"));
  await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(screen.getAllByText("Processing").length).toBeGreaterThan(0));
  go("Away");
  await serverAnswers();
  go("Back to it");

  expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong on our side");
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  // Sending again takes the old message away at once.
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

test("leaving half-way through sending says it was not sent, and why", async () => {
  slowServer({ sent: 0.5 });
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
  await waitFor(() => expect(screen.getAllByText(/50/).length).toBeGreaterThan(0));
  go("Away");
  go("Back to it");

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This wasn't sent, because you left the page while it was going.",
  );
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Submit work" })).toBeEnabled();
});

test("a cancel is not called leaving the page", async () => {
  slowServer({ sent: 0.5 });
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
  fireEvent.click(await screen.findByRole("button", { name: /Cancel/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Submit work" })).toBeEnabled());
  go("Away");
  go("Back to it");

  await photos();
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("half an hour after a send that failed, the page still says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    stubXhr(() => ({ status: 500, body: { detail: "Down" } }));
    start("/student/homework/4");
    add(await photos(), page("1.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
    await screen.findByRole("alert");
    go("Away");
    act(() => vi.advanceTimersByTime(30 * 60_000));
    go("Back to it");
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong on our side");
    expect(screen.getByText("1.pdf")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

const HAND_INS = [
  ["homework", "/student/homework/4", "Submit work"],
  ["a mock", "/student/mocks/4", "Hand in"],
  ["a past paper", "/student/past-papers/4", "Hand in"],
];

test.each(HAND_INS)(
  "%s: a connection that drops for good leaves the work and the reason on screen",
  async (_, path, button) => {
    stubXhr(() => ({ status: 500, body: { detail: "Down" } }));
    const client = start(path);
    add(await photos(), page("1.pdf"));
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: button }));
    await screen.findByRole("alert");
    // As coming back to the tab does.
    await act(() => client.refetchQueries());
    // The query library tells the page a moment later.
    await act(() => new Promise((r) => setTimeout(r, 50)));

    expect(screen.getByRole("button", { name: button })).toBeEnabled();
    expect(screen.getByText("1.pdf")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("alert")
        .some((a) => /Something went wrong on our side/.test(a.textContent!)),
    ).toBe(true);
  },
);

test.each(HAND_INS)(
  "%s: a send that failed says so though nothing else ever answers",
  async (_, path, button) => {
    stubXhr(() => ({ status: 500, body: { detail: "Down" } }));
    start(path);
    add(await photos(), page("1.pdf"));
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong on our side");
    expect(screen.getByRole("button", { name: button })).toBeEnabled();
  },
);

const lostAnswer = () =>
  stubXhr(() => {
    throw new TypeError("Network request failed");
  });

test.each(HAND_INS)(
  "%s that arrived, with only the answer lost, never says it could not be sent",
  async (_, path, button) => {
    const client = start(path);
    add(await photos(), page("1.pdf"));
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    lostAnswer();
    serverHolds(new Date().toISOString());
    fireEvent.click(screen.getByRole("button", { name: button }));

    await waitFor(() => expect(client.getQueriesData({ queryKey: ["unsent-work"] })).toEqual([]));
    expect(screen.queryByText("1.pdf")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

/** The page has settled: it asked the server again and drew what it said. */
const settled = () => act(() => new Promise((r) => setTimeout(r, 80)));
const offline = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
const send = async (button = "Submit work") => {
  await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: button }));
};

test("a lost answer is put right on the next visit, when the page could not ask at the time", async () => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  lostAnswer();
  offline();
  await send();
  await screen.findByRole("alert");
  // Pressed again with nothing changed: whichever arrived, it is this work.
  await send();
  await settled();
  go("Away");
  serverHolds(new Date().toISOString());
  go("Back to it");
  await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
  expect(screen.getByText(/Submitted \d/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a send that took five minutes and arrived is known for what it is", async () => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  const later = Date.now() + 5 * 60_000;
  serverHolds(new Date(later).toISOString());
  const clock = vi.spyOn(Date, "now");
  try {
    stubXhr(() => {
      clock.mockReturnValue(later);
      throw new TypeError("Network request failed");
    });
    await send();
    await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
  } finally {
    clock.mockRestore();
  }
});

test.each([
  ["first", -60],
  ["second", 0],
])("of two tries at the same work, the %s arriving is enough", async (_, minutes) => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    lostAnswer();
    offline();
    clock.mockReturnValue(now - 60 * 60_000);
    await send();
    await screen.findByRole("alert");
    await settled();
    clock.mockReturnValue(now);
    serverHolds(new Date(now + minutes * 60_000).toISOString());
    await send();
    await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
  } finally {
    clock.mockRestore();
  }
});

test("nothing is let go while a second try is still going", async () => {
  const client = start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  lostAnswer();
  offline();
  await send();
  await screen.findByRole("alert");
  await settled();
  const answerNow = slowServer();
  await send();
  serverHolds(new Date().toISOString());
  await act(() => client.refetchQueries());
  await settled();
  expect(screen.getByText("1.pdf")).toBeInTheDocument();
  await answerNow();
  await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
});

/* Everything below keeps the student's work: the server holds something, and it
   is not certain that it is this. */

const stillThere = async (...names: string[]) => {
  await settled();
  for (const name of names) expect(screen.getByText(name)).toBeInTheDocument();
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
};

test("the page added after a lost answer is kept, sent again or not", async () => {
  const client = start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  lostAnswer();
  offline();
  await send();
  await screen.findByRole("alert");
  add(await photos(), page("2.pdf"));
  serverHolds(new Date().toISOString());
  await act(() => client.refetchQueries());
  await stillThere("1.pdf", "2.pdf");

  // And sent again, when what turns up is still the first.
  await send();
  await stillThere("1.pdf", "2.pdf");
});

test.each(HAND_INS)(
  "%s: nothing is let go when it was not known what the server held",
  async (_, path, button) => {
    const client = start(path);
    add(await photos(), page("1.pdf"));
    // Asked again, and no answer: what the page knew is no longer sure.
    offline();
    go("Away");
    go("Back to it");
    await settled();
    lostAnswer();
    serverHolds(new Date().toISOString());
    // Before the page has asked again.
    await send(button);
    await settled();
    // Looked for where it is kept: a mock's page shows no form once one is held.
    expect(client.getQueriesData({ queryKey: ["unsent-work"] })).toHaveLength(1);
  },
);

test.each([
  ["before this one", -10],
  ["after it", 10],
])("work sent from another device %s is not taken for it", async (_, minutes) => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  lostAnswer();
  serverHolds(new Date(Date.now() + minutes * 60_000).toISOString());
  await send();
  await stillThere("1.pdf");
});

test("a past paper's date put right after a lost answer is kept", async () => {
  const client = start("/student/past-papers/4");
  add(await photos(), page("1.pdf"));
  lostAnswer();
  offline();
  await send("Hand in");
  await screen.findByRole("alert");
  fireEvent.change(screen.getByLabelText("When did you sit it?"), {
    target: { value: "2026-12-01" },
  });
  serverHolds(new Date().toISOString());
  await act(() => client.refetchQueries());
  await settled();
  expect(client.getQueriesData({ queryKey: ["unsent-work"] })).toHaveLength(1);
});

test("a page added after a send that worked is not taken for it", async () => {
  const client = start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  stubXhr(() => ({ status: 200, body: NOT_SENT }));
  // It arrives, and the signal goes before the page can ask what is held now.
  offline();
  await send();
  await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
  // Still being asked for, as with a signal that comes and goes.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  client.setQueryData(["my-submission", 4], NOT_SENT, { updatedAt: Date.now() - 1000 });
  add(await photos(), page("2.pdf"));
  lostAnswer();
  await send();
  await screen.findByRole("alert");
  serverHolds(new Date().toISOString());
  await act(() => client.refetchQueries());
  await stillThere("2.pdf");
});

test("after a send that worked, the next one can be known too", async () => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  const first = new Date(Date.now() - 1000).toISOString();
  stubXhr(() => ({ status: 200, body: NOT_SENT }));
  serverHolds(first);
  await send();
  await screen.findByText(/Submitted \d/);
  await settled();
  add(await photos(), page("2.pdf"));
  lostAnswer();
  serverHolds(new Date(Date.now() + 1000).toISOString());
  await send();
  await waitFor(() => expect(screen.queryByText("2.pdf")).not.toBeInTheDocument());
});

test("a page added after the server broke off is not taken for what it had", async () => {
  const client = start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  stubXhr(() => ({ status: 504, body: { detail: "Too slow" } }));
  await send();
  await screen.findByRole("alert");
  await settled();
  add(await photos(), page("2.pdf"));
  lostAnswer();
  await send();
  await settled();
  serverHolds(new Date().toISOString());
  await act(() => client.refetchQueries());
  await stillThere("1.pdf", "2.pdf");
});

test("work sent from another device between two tries is not taken for either", async () => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    lostAnswer();
    offline();
    clock.mockReturnValue(now - 60 * 60_000);
    await send();
    await screen.findByRole("alert");
    clock.mockReturnValue(now);
    serverHolds(new Date(now - 30 * 60_000).toISOString());
    await send();
    await stillThere("1.pdf");
  } finally {
    clock.mockRestore();
  }
});

test("a send the server refused is not taken for one that arrived", async () => {
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  stubXhr(() => ({ status: 413, body: { detail: "Too big" } }));
  serverHolds(new Date().toISOString());
  await send();
  await stillThere("1.pdf");
});

test("work sent again that did not arrive says so, beside when the first was sent", async () => {
  const first = new Date().toISOString();
  start("/student/homework/4");
  await photos();
  serverHolds(first);
  go("Away");
  go("Back to it");
  await screen.findByText(/Submitted \d/);
  add(await photos(), page("2.pdf"));
  lostAnswer();
  await send();
  await stillThere("2.pdf");
});

test("with no connection a send is tried and says it failed, not left spinning", async () => {
  const sent = stubXhr(() => ({ status: 500, body: { detail: "Down" } }));
  start("/student/homework/4");
  add(await photos(), page("1.pdf"));
  onlineManager.setOnline(false);
  try {
    fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  } finally {
    onlineManager.setOnline(true);
  }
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

test("what was sent is let go, not kept until signing out", async () => {
  stubXhr(() => ({ status: 200, body: NOT_SENT }));
  const client = start("/student/homework/4");
  for (const name of ["1.pdf", "2.pdf", "3.pdf"]) {
    add(await photos(), page(name));
    fireEvent.click(screen.getByRole("button", { name: "Submit work" }));
    await waitFor(() => expect(screen.queryByText(name)).not.toBeInTheDocument());
  }
  // Only the last, which the page may still be reading.
  expect(client.getMutationCache().getAll()).toHaveLength(1);
});

test("half an hour on another screen loses nothing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    start("/student/homework/4");
    fireEvent.change(await answerBox(), { target: { value: "Isotopes" } });
    go("Away");
    act(() => vi.advanceTimersByTime(30 * 60_000));
    go("Back to it");
    expect(await answerBox()).toHaveValue("Isotopes");
  } finally {
    vi.useRealTimers();
  }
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
  // Still on its way, so there is nothing to press a second time.
  expect(screen.getByRole("button", { name: /Submit work/ })).toBeDisabled();

  await serverAnswers();

  await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
});

test.each([
  ["homework", "/student/homework/4", "Submit work"],
  ["a mock", "/student/mocks/4", "Hand in"],
  ["a past paper", "/student/past-papers/4", "Hand in"],
])(
  "nothing on %s can change while it is on its way, and it is all gone after",
  async (_, path, button) => {
    const serverAnswers = slowServer();
    start(path);
    add(await photos(), page("1.pdf"));
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(screen.getAllByText("Processing").length).toBeGreaterThan(0));

    const form = screen.getByRole("button", { name: new RegExp(button) }).closest("form")!;
    const boxes = form.querySelectorAll("input, textarea");
    expect(boxes.length).toBeGreaterThan(1);
    for (const box of boxes) expect(box).toBeDisabled();

    await serverAnswers();

    await waitFor(() => expect(screen.queryByText("1.pdf")).not.toBeInTheDocument());
    for (const box of form.querySelectorAll("input, textarea")) expect(box).toBeEnabled();
  },
);

test("reloading asks first on any screen, only while something is unsent", async () => {
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const client = start("/student/homework/4");
  // The real app, showing a page with nothing to hand in on it.
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/privacy"]}>
          <App />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  const box = await answerBox();
  expect(asks()).toBe(false);

  fireEvent.change(box, { target: { value: "Isotopes" } });
  expect(asks()).toBe(true);
  go("Away");
  expect(asks()).toBe(true);

  go("Back to it");
  fireEvent.change(await answerBox(), { target: { value: " " } });
  expect(asks()).toBe(false);
});
