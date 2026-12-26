import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import AssignmentCreatePage from "../tutor/AssignmentCreatePage";

/* Chapter-scoped classifieds (3.1, AV-20/AV-21). What has to hold on screen:
   a classified is filed under the chapter the tutor is starting, the notes that
   travel with it reach the server, and — because those notes are marking
   context the AI will act on — a correction to a reused classified lands *before*
   work is set from it. */

const SUBJECT = {
  id: 7,
  exam_board: "Edexcel IGCSE",
  code: "4CH1",
  name: "Chemistry",
  grade_scale: "9-1",
};

// Teaching order, deliberately not code order: a tutor may teach chapter 4
// before chapter 3, so a list sorted by code would prove nothing.
const CHAPTERS = [
  { id: 21, code: "2", title: "Bonding", position: 1 },
  { id: 22, code: "1", title: "States of matter", position: 2 },
];

const CLASSIFIED = {
  id: 55,
  subject_id: 7,
  title: "Bonding classified",
  file_name: "bonding.pdf",
  mark_scheme_name: null,
  chapter_id: 21,
  notes: "Accept either sign convention.",
};

function stub({ classifieds = [] as (typeof CLASSIFIED)[], holdPatch = false } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  /** Resolves the held PATCH, so a test can prove the assignment is not created
   *  until the classified's notes have actually landed. */
  let releasePatch = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

      if (method === "GET" && path === "/api/v1/groups/3")
        return json({
          id: 3,
          name: "Chem Y10",
          subject: SUBJECT,
          members: [],
          member_count: 0,
          students_with_evidence: 0,
          published_assignment_count: 0,
          awaiting_review_count: 0,
          next_lesson: null,
        });
      if (method === "GET" && path === "/api/v1/subjects/7/chapters") return json(CHAPTERS);
      if (method === "GET" && path === "/api/v1/classifieds") return json(classifieds);

      if (method === "POST" && path === "/api/v1/assignments/upload") {
        const form = init?.body as FormData;
        calls.push({
          method,
          path,
          body: { chapter_id: form.get("chapter_id"), notes: form.get("notes") },
        });
        return json(
          { id: 9, group_id: 3, title: "paper", status: "extracting", questions: [] },
          201,
        );
      }
      if (method === "PATCH" && path === "/api/v1/classifieds/55") {
        const body = JSON.parse(String(init?.body));
        calls.push({ method, path, body });
        const answer = () => json({ ...CLASSIFIED, ...body });
        if (!holdPatch) return answer();
        return new Promise<Response>((resolve) => {
          releasePatch = () => resolve(answer());
        });
      }
      if (method === "POST" && path === "/api/v1/assignments") {
        calls.push({ method, path, body: JSON.parse(String(init?.body)) });
        return json(
          { id: 9, group_id: 3, title: "Homework", status: "extracting", questions: [] },
          201,
        );
      }
      return json({ detail: `unstubbed ${method} ${path}` }, 404);
    }),
  );
  return { calls, releasePatch: () => releasePatch() };
}

function SetHomework() {
  const navigate = useNavigate();
  return (
    <>
      <p>Assignment page</p>
      <button onClick={() => navigate(-1)}>Back</button>
    </>
  );
}

function renderPage(entry = "/tutor/groups/3/homework/new") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/tutor/groups/3/homework", entry]}>
        <Routes>
          <Route path="/tutor/groups/:groupId/homework/new" element={<AssignmentCreatePage />} />
          <Route path="/tutor/groups/:groupId/homework" element={<p>Homework list</p>} />
          <Route path="/tutor/assignments/:id" element={<SetHomework />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openDetails() {
  fireEvent.click(await screen.findByRole("button", { name: /Optional details/ }));
}

function dropFile() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["%PDF-1.4"], "bonding.pdf", { type: "application/pdf" });
  fireEvent.change(input, { target: { files: [file] } });
}

afterEach(() => vi.unstubAllGlobals());

test("a new paper is filed under a chapter, in teaching order, with its notes", async () => {
  const { calls } = stub();
  renderPage();
  dropFile();
  await openDetails();

  const picker = await screen.findByLabelText(/Chapter this paper belongs to/);
  expect(Array.from(picker.querySelectorAll("option")).map((o) => o.textContent)).toEqual([
    "Not set",
    "2 — Bonding",
    "1 — States of matter",
  ]);

  fireEvent.change(picker, { target: { value: "22" } });
  fireEvent.change(screen.getByLabelText(/Marking notes for this paper/), {
    target: { value: "Method marks stand even with the wrong answer." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));

  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toEqual({
    chapter_id: "22",
    notes: "Method marks stand even with the wrong answer.",
  });
});

test("the screen says marking follows the notes, over the mark scheme", async () => {
  stub();
  renderPage();
  dropFile();
  await openDetails();

  // PROD-1: the notes are the first layer of the marking context and outrank the
  // official scheme (services/marking_context.py, and the marking prompt).
  const hint = await screen.findByText(/Avora follows these when it marks this paper/);
  expect(hint.textContent).toMatch(/even where the mark scheme says something else/);
});

test("reusing a classified shows its own chapter and notes", async () => {
  stub({ classifieds: [CLASSIFIED] });
  renderPage();

  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "55" } });
  await openDetails();

  await waitFor(() =>
    expect(
      (screen.getByLabelText(/Chapter this paper belongs to/) as HTMLSelectElement).value,
    ).toBe("21"),
  );
  expect((screen.getByLabelText(/Marking notes for this paper/) as HTMLTextAreaElement).value).toBe(
    CLASSIFIED.notes,
  );
});

test("a correction to a reused classified is saved before work is set from it", async () => {
  const { calls, releasePatch } = stub({ classifieds: [CLASSIFIED], holdPatch: true });
  renderPage();

  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "55" } });
  await openDetails();
  await waitFor(() =>
    expect(
      (screen.getByLabelText(/Marking notes for this paper/) as HTMLTextAreaElement).value,
    ).toBe(CLASSIFIED.notes),
  );
  fireEvent.change(screen.getByLabelText(/Marking notes for this paper/), {
    target: { value: "Only the 2019 convention now." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));

  // The PATCH is held open. Homework created against stale notes would be
  // marked against them, so the assignment must not exist yet — issuing both
  // requests together would be a race, not a sequence.
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({
    method: "PATCH",
    body: { chapter_id: 21, notes: "Only the 2019 convention now." },
  });

  releasePatch();
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].path).toBe("/api/v1/assignments");
});

test("an untouched classified is not rewritten", async () => {
  const { calls } = stub({ classifieds: [CLASSIFIED] });
  renderPage();

  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "55" } });
  await openDetails();
  await waitFor(() =>
    expect(
      (screen.getByLabelText(/Marking notes for this paper/) as HTMLTextAreaElement).value,
    ).toBe(CLASSIFIED.notes),
  );
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));

  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].path).toBe("/api/v1/assignments");
});

test("swapping the file does not carry the old paper's chapter and notes over", async () => {
  const { calls } = stub();
  renderPage();
  dropFile();
  await openDetails();

  fireEvent.change(await screen.findByLabelText(/Chapter this paper belongs to/), {
    target: { value: "21" },
  });
  fireEvent.change(screen.getByLabelText(/Marking notes for this paper/), {
    target: { value: "Bonding-specific guidance." },
  });

  // A different classified. Notes written about the first one would steer the
  // marking of this one, so they must not survive the swap.
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File(["%PDF-1.4"], "states.pdf", { type: "application/pdf" })] },
  });

  expect((screen.getByLabelText(/Chapter this paper belongs to/) as HTMLSelectElement).value).toBe(
    "",
  );
  expect((screen.getByLabelText(/Marking notes for this paper/) as HTMLTextAreaElement).value).toBe(
    "",
  );

  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toEqual({ chapter_id: null, notes: null });
});

test("the title is optional only when a reused paper already has one", async () => {
  stub({ classifieds: [CLASSIFIED] });
  renderPage();
  await openDetails();

  // No paper: the title is all an empty assignment has, so it is required and
  // there is no file name to fall back to.
  const title = screen.getByRole("textbox", { name: /^Title/ });
  expect(title).toBeRequired();
  expect(title).toHaveAccessibleName("Title");
  expect(screen.queryByText(/Leave it empty to use/)).not.toBeInTheDocument();

  // A reused paper has a title of its own to fall back to.
  fireEvent.change(await screen.findByLabelText(/Or reuse a paper/), { target: { value: "55" } });
  expect(title).not.toBeRequired();
  expect(title).toHaveAccessibleName(/^Title\s*\(optional\)$/);
  expect(screen.getByText("Leave it empty to use that paper's title.")).toBeInTheDocument();

  // A new file suggests one, in a box the tutor must not leave empty (T-062).
  dropFile();
  expect(screen.getByRole("textbox", { name: /^Title/ })).toBeRequired();
  expect(screen.getByRole("textbox", { name: /^Title/ })).not.toHaveValue("");
});

test("Back after setting homework goes past the empty form", async () => {
  stub();
  renderPage();
  dropFile();
  fireEvent.click(await screen.findByRole("button", { name: "Set homework" }));
  await screen.findByText("Assignment page");

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText("Homework list")).toBeInTheDocument();
});

test("coming from a chapter on Today files the paper under it, unless the tutor says otherwise", async () => {
  const { calls } = stub();
  const { unmount } = renderPage(`/tutor/groups/3/homework/new?chapter=${CHAPTERS[1].id}`);
  dropFile();
  await openDetails();
  expect(await screen.findByLabelText(/Chapter this paper belongs to/)).toHaveValue(
    String(CHAPTERS[1].id),
  );
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toMatchObject({ chapter_id: String(CHAPTERS[1].id) });
  unmount();

  renderPage(`/tutor/groups/3/homework/new?chapter=${CHAPTERS[1].id}`);
  dropFile();
  await openDetails();
  const picker = await screen.findByLabelText(/Chapter this paper belongs to/);
  fireEvent.change(picker, { target: { value: "" } });
  expect(picker).toHaveValue("");
});

test("a chapter this subject does not have is not sent", async () => {
  const { calls } = stub();
  renderPage("/tutor/groups/3/homework/new?chapter=9999");
  dropFile();
  await openDetails();
  expect(await screen.findByLabelText(/Chapter this paper belongs to/)).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toMatchObject({ chapter_id: null });
});

test("a paper used again keeps its own chapter, whatever Today asked for", async () => {
  const other = CHAPTERS.find((c) => c.id !== CLASSIFIED.chapter_id)!;
  const { calls } = stub({ classifieds: [CLASSIFIED] });
  renderPage(`/tutor/groups/3/homework/new?chapter=${other.id}`);
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "55" } });
  await openDetails();
  await waitFor(() =>
    expect(screen.getByLabelText(/Chapter this paper belongs to/)).toHaveValue(
      String(CLASSIFIED.chapter_id),
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(calls.map((c) => c.method)).toEqual(["POST"]));
});
