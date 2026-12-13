import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { Kpi, Tabs } from "../components/ui";

test("a Kpi with no value shows a dash and says there is no data, never 0", () => {
  render(<Kpi label="Average" />);
  expect(screen.getByText("–")).toBeInTheDocument();
  // Said in words on screen, not left as a bare dash.
  expect(screen.getByText("No data yet")).toBeVisible();
  expect(screen.queryByText("0")).not.toBeInTheDocument();
});

test("a NaN value is missing too", () => {
  render(<Kpi label="Average" value={Number.NaN} />);
  expect(screen.getByText("No data yet")).toBeInTheDocument();
  expect(screen.queryByText("NaN")).not.toBeInTheDocument();
});

test("a Kpi shows its value and suffix, and a real zero stays a zero", () => {
  render(<Kpi label="Handed in" value={0} suffix="of 12" />);
  expect(screen.getByText("0")).toBeInTheDocument();
  expect(screen.getByText("of 12")).toBeInTheDocument();
  expect(screen.queryByText("No data yet")).not.toBeInTheDocument();
});

test("link tabs mark the current page", () => {
  render(
    <MemoryRouter initialEntries={["/a/two"]}>
      <Tabs
        label="Sections"
        items={[
          { id: "one", label: "One", to: "/a/one" },
          { id: "two", label: "Two", to: "/a/two", badge: 2 },
        ]}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole("link", { name: /Two/ })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "One" })).not.toHaveAttribute("aria-current");
});

test("button tabs expose tab semantics and move focus with the arrow keys", () => {
  const onSelect = vi.fn();
  render(
    <Tabs
      label="Sections"
      idPrefix="x"
      selected="a"
      onSelect={onSelect}
      items={[
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ]}
    />,
  );
  const [a, b] = screen.getAllByRole("tab");
  expect(a).toHaveAttribute("aria-selected", "true");
  expect(b).toHaveAttribute("tabindex", "-1");
  fireEvent.keyDown(a, { key: "ArrowRight" });
  expect(b).toHaveFocus();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(b);
  expect(onSelect).toHaveBeenCalledWith("b");
});

test("tabs never use a negative margin, which clipped the underline in the scrolling bar", () => {
  render(
    <MemoryRouter>
      <Tabs label="S" items={[{ id: "a", label: "A", to: "/a" }]} />
      <Tabs label="B" selected="a" items={[{ id: "a", label: "A" }]} />
    </MemoryRouter>,
  );
  for (const el of [screen.getByRole("link"), screen.getByRole("tab")])
    expect(el.className).not.toContain("-mb-px");
});
