import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import AssignmentCreatePage from "../tutor/AssignmentCreatePage";

/* Homework used to reach students titled with the raw file name, because the
   only title box was inside a closed "Optional details" (T-062). */

const sent: (string | null)[] = [];

function open() {
  sent.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path.endsWith("/assignments/upload")) {
        sent.push((init?.body as FormData).get("title") as string | null);
        return new Response(JSON.stringify({ id: 9 }), { status: 201 });
      }
      const body = path.endsWith("/groups/3") ? { id: 3, subject: { id: 7 } } : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  const { container } = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/tutor/groups/3/new-homework"]}>
        <Routes>
          <Route path="/tutor/groups/:groupId/new-homework" element={<AssignmentCreatePage />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const choose = (name: string) =>
    fireEvent.change(input, { target: { files: [new File(["x"], name)] } });
  return { choose, title: () => screen.getByLabelText(/^Title/) as HTMLInputElement };
}

afterEach(() => vi.unstubAllGlobals());

test("a chosen paper puts a readable title in view, and that is what is sent", async () => {
  const { choose, title } = open();
  choose("CH-01_HW_Q copy.pdf");
  expect(title().value).toBe("CH 01 HW Q");
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(sent).toEqual(["CH 01 HW Q"]));
});

test("a title the tutor typed survives choosing another paper; a suggestion does not", () => {
  const { choose, title } = open();
  choose("first_paper.pdf");
  choose("second_paper.pdf");
  expect(title().value).toBe("second paper");
  fireEvent.change(title(), { target: { value: "Bonding practice" } });
  choose("third_paper.pdf");
  expect(title().value).toBe("Bonding practice");
});

test("a phone photo's name is not offered, and the tutor is asked for one", () => {
  const { choose, title } = open();
  choose("IMG_4021.HEIC");
  expect(title().value).toBe("");
  expect(screen.getByText(/give the paper a name/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Set homework" })).toBeDisabled();
});
