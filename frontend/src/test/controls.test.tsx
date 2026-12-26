import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi, type Mock } from "vitest";
import { Field, FileInput, Input, Select, Textarea } from "../components/controls";

/* The shared form controls. Their classes are the contract — Tailwind can only
   act on what reaches the class attribute — so these read the rendered class
   list rather than trusting the source. */

function classes(el: HTMLElement): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

test("a responsive width keeps the full-width default below its breakpoint", () => {
  // `sm:w-24` says nothing about small screens. Dropping `w-full` for it left
  // the field at its intrinsic width on a phone.
  render(<Input aria-label="Name" className="sm:w-24" />);
  const cls = classes(screen.getByLabelText("Name"));
  expect(cls).toContain("w-full");
  expect(cls).toContain("sm:w-24");
});

test("an unprefixed size replaces the default rather than fighting it", () => {
  render(<Select aria-label="Audience" className="h-8 w-auto" />);
  const cls = classes(screen.getByLabelText("Audience"));
  expect(cls).not.toContain("w-full");
  expect(cls).not.toContain("h-10");
  expect(cls).toEqual(expect.arrayContaining(["h-8", "w-auto"]));
});

test("a min-height is not mistaken for a height", () => {
  render(<Input aria-label="Code" className="min-h-12" />);
  expect(classes(screen.getByLabelText("Code"))).toContain("h-10");
  render(<Textarea aria-label="Notes" className="h-32" />);
  expect(classes(screen.getByLabelText("Notes"))).toContain("min-h-[5rem]");
});

test("the select's arrow is one class, not an SVG cut up at its spaces", () => {
  // The chevron used to be an inline data URL inside an arbitrary-value
  // utility. A class attribute splits on whitespace, so every space in the SVG
  // became a class boundary, Tailwind generated nothing, and no arrow drew.
  render(<Select aria-label="Subject" />);
  const cls = classes(screen.getByLabelText("Subject"));
  expect(cls).toContain("avora-select");
  expect(cls).toContain("appearance-none");
  for (const token of cls) {
    expect(token).not.toMatch(/svg|url\(|%22|[<>=]/);
  }
});

test("a field adds its hint to the control's own description", () => {
  render(
    <>
      <p id="extra">Shown on the report.</p>
      <Field label="Title" hint="Keep it short.">
        <Input aria-describedby="extra" />
      </Field>
    </>,
  );
  const input = screen.getByLabelText("Title");
  const ids = input.getAttribute("aria-describedby")!.split(" ");
  expect(ids[0]).toBe("extra");
  expect(ids).toHaveLength(2);
  expect(document.getElementById(ids[1])).toHaveTextContent("Keep it short.");
});

test("a field leaves the control's invalid state alone until it has an error", () => {
  const { rerender } = render(
    <Field label="Threshold">
      <Input aria-invalid />
    </Field>,
  );
  expect(screen.getByLabelText("Threshold")).toHaveAttribute("aria-invalid", "true");

  rerender(
    <Field label="Threshold" hint="0 to 100." error="Enter a number.">
      <Input />
    </Field>,
  );
  const input = screen.getByLabelText("Threshold");
  expect(input).toHaveAttribute("aria-invalid", "true");
  // The error replaces the hint on screen, so the hint is not referenced.
  const ids = input.getAttribute("aria-describedby")!.split(" ");
  expect(ids).toHaveLength(1);
  expect(document.getElementById(ids[0])).toHaveTextContent("Enter a number.");
});

// ---- FileInput: a hand-in is usually photographed one page at a time ----

const page = (name: string, content = name, lastModified = 1) =>
  new File([content], name, { type: "image/jpeg", lastModified });

function choose(input: HTMLElement, ...files: File[]) {
  fireEvent.change(input, { target: { files } });
}

/** The files last handed to the form are these very ones, in this order. Checked
    one by one with `toBe`: jsdom keeps a File's name and content out of sight,
    so `toEqual` calls any two photos equal. */
function expectSent(onFiles: Mock, ...files: File[]) {
  const sent = onFiles.mock.lastCall?.[0] as File[];
  expect(sent).toHaveLength(files.length);
  files.forEach((file, i) => expect(sent[i]).toBe(file));
}

test("pages added one at a time are all kept, in the order they were added", () => {
  const onFiles = vi.fn();
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={onFiles} />
    </Field>,
  );
  const input = screen.getByLabelText("Your answers");
  const [one, two, three] = [page("3.jpg"), page("1.jpg"), page("2.jpg")];

  choose(input, one);
  choose(input, two, three);

  expectSent(onFiles, one, two, three);
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    expect.stringContaining("3.jpg"),
    expect.stringContaining("1.jpg"),
    expect.stringContaining("2.jpg"),
  ]);
  expect(screen.getByText("3 files added")).toBeInTheDocument();
});

test("a page can be taken out, and focus is not lost with its button", () => {
  const onFiles = vi.fn();
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={onFiles} />
    </Field>,
  );
  const input = screen.getByLabelText("Your answers");
  const [one, two] = [page("1.jpg"), page("2.jpg")];
  choose(input, one, two);

  fireEvent.click(screen.getByRole("button", { name: "Remove file 1, 1.jpg" }));

  expectSent(onFiles, two);
  expect(screen.queryByText("1.jpg")).not.toBeInTheDocument();
  expect(input).toHaveFocus();
});

test("only the page asked for is taken out, when all have the same name", () => {
  const onFiles = vi.fn();
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={onFiles} />
    </Field>,
  );
  const [one, two, three] = [1, 2, 3].map((n) => page("image.jpg", `page ${n}`, n));
  choose(screen.getByLabelText("Your answers"), one, two, three);

  fireEvent.click(screen.getByRole("button", { name: "Remove file 2, image.jpg" }));

  expectSent(onFiles, one, three);
});

test("closing the picker without choosing keeps the pages, and the same page is not added twice", () => {
  const onFiles = vi.fn();
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={onFiles} />
    </Field>,
  );
  const input = screen.getByLabelText("Your answers");
  const one = page("1.jpg");
  choose(input, one);

  choose(input);
  expect(screen.getAllByRole("listitem")).toHaveLength(1);

  // The browser hands over a new File each time, even for the same photo.
  choose(input, page("1.jpg"));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expectSent(onFiles, one);

  // Nor twice within one choice.
  const two = page("2.jpg");
  choose(input, two, page("2.jpg"));
  expectSent(onFiles, one, two);
});

test("two different photos with the same name are both kept", () => {
  // A phone's camera calls every photo "image.jpg".
  const onFiles = vi.fn();
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={onFiles} />
    </Field>,
  );
  const input = screen.getByLabelText("Your answers");
  const first = page("image.jpg", "page 1", 1);
  const second = page("image.jpg", "page 2", 2);
  const bigger = page("image.jpg", "page 3, larger", 2);
  choose(input, first);
  choose(input, second);
  choose(input, bigger);

  expectSent(onFiles, first, second, bigger);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});

test("a picker for one file still replaces its choice", () => {
  const onFiles = vi.fn();
  render(
    <Field label="Mark scheme">
      <FileInput onFiles={onFiles} />
    </Field>,
  );
  const input = screen.getByLabelText("Mark scheme");
  const second = page("second.jpg");
  choose(input, page("first.jpg"));
  choose(input, second);

  expectSent(onFiles, second);
  expect(screen.getByText("second.jpg")).toBeInTheDocument();
  expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The browser reading a photo, answered by hand. */
function photoReader() {
  const answers: { good: (b: ImageBitmap) => void; bad: () => void }[] = [];
  const read = vi.fn(
    () =>
      new Promise<ImageBitmap>((good, reject) => {
        answers.push({ good, bad: () => reject(new Error("cannot read it")) });
      }),
  );
  vi.stubGlobal("createImageBitmap", read);
  return { read, answers };
}

function pickPhotos(...files: File[]) {
  render(
    <Field label="Your answers">
      <FileInput multiple onFiles={vi.fn()} />
    </Field>,
  );
  choose(screen.getByLabelText("Your answers"), ...files);
  return screen.getAllByRole("listitem");
}

const jpeg = () => new File(["a"], "image.jpg", { type: "image/jpeg" });

test("a photo is drawn small beside its name, and anything else gets a page icon", async () => {
  const { read, answers } = photoReader();
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  // The full photo, as from a browser that ignores the size asked for.
  const small = { width: 3000, height: 4000, close: vi.fn() };
  const [photo, pdf] = pickPhotos(jpeg(), new File(["b"], "scan.pdf", { type: "application/pdf" }));
  expect(read).toHaveBeenCalledTimes(1);
  expect(photo.querySelector("canvas")).toHaveAttribute("hidden");

  await act(async () => answers[0].good(small as unknown as ImageBitmap));
  const picture = photo.querySelector("canvas")!;
  expect(picture).not.toHaveAttribute("hidden");
  expect([picture.width, picture.height]).toEqual([120, 160]);
  expect(drawImage).toHaveBeenCalledWith(small, 0, 0, 120, 160);
  expect(small.close).toHaveBeenCalledTimes(1);
  expect(pdf.querySelector("canvas")).toHaveAttribute("hidden");
});

test("a photo the browser cannot read keeps the page icon and its name", async () => {
  const { answers } = photoReader();
  const [photo] = pickPhotos(jpeg());
  await act(async () => answers[0].bad());
  expect(photo.querySelector("canvas")).toHaveAttribute("hidden");
  expect(photo).toHaveTextContent("image.jpg");
});

test("a photo taken out before it was read is let go", async () => {
  const { answers } = photoReader();
  const small = { width: 120, height: 160, close: vi.fn() };
  pickPhotos(jpeg());
  fireEvent.click(screen.getByRole("button", { name: "Remove file 1, image.jpg" }));
  await act(async () => answers[0].good(small as unknown as ImageBitmap));
  expect(small.close).toHaveBeenCalledTimes(1);
});

test("a browser that cannot shrink photos shows the page icon", () => {
  vi.stubGlobal("createImageBitmap", undefined);
  Reflect.deleteProperty(window, "createImageBitmap");
  const [photo] = pickPhotos(jpeg());
  expect(photo.querySelector("canvas")).toHaveAttribute("hidden");
  expect(photo).toHaveTextContent("image.jpg");
});
