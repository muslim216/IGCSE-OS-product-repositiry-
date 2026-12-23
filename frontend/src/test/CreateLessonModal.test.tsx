import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { Group } from "../api/groups";
import CreateLessonModal from "../tutor/today/CreateLessonModal";

afterEach(() => vi.unstubAllGlobals());

test("scheduling a lesson refreshes both reads Today is drawn from", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
  const client = new QueryClient();
  client.setQueryData(["today"], {});
  client.setQueryData(["today-overview"], {});
  const onCreated = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <CreateLessonModal
        open
        onClose={() => {}}
        groups={[{ id: 5, name: "Physics A", subject: { name: "Physics" } } as Group]}
        onCreated={onCreated}
      />
    </QueryClientProvider>,
  );
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  // The week grid reads the second; "today" does not prefix-match it.
  expect(client.getQueryState(["today"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["today-overview"])?.isInvalidated).toBe(true);
});
