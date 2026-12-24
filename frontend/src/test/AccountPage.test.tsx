import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import type { User } from "../api/client";

const auth = vi.hoisted(() => ({ role: "student" }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "Sara Ali", email: "s@example.com", username: null, role: auth.role },
    signOut: vi.fn(),
  }),
  useApplyUser: () => vi.fn(),
  useMyTimezone: () => null,
}));
import AccountPage from "../components/AccountPage";

afterEach(() => vi.unstubAllGlobals());

// A tutor can rename their student. Nobody can change a parent's details for
// them, so a parent is not sent to someone who can't help.
test.each<[User["role"], boolean]>([
  ["student", true],
  ["parent", false],
  ["tutor", false],
])("a %s is told who can correct their name: %s", async (role, told) => {
  auth.role = role;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("[]", { status: 200 })),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Sara Ali")).toBeInTheDocument();
  const line = screen.queryByText("If your name is wrong, tell your tutor.");
  if (told) expect(line).toBeInTheDocument();
  else expect(line).not.toBeInTheDocument();
});
