import { expect, test } from "vitest";

/* A state is a coloured word, not a filled label (T-100). index.css strips the
   fill and side padding from the green, amber and red tones. The quiet grey has
   other uses, so it is not stripped, and a state given it is the one pill left in
   a list of words. Tags, such as a topic's name, may keep the grey, and each is
   counted below. */

const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../test/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});

/** Where the grey is not a state, and how many each file has: a topic's name,
    "Past paper" or "Mock", a topic's weight, and the heading row of the privacy table. */
const TAGS: Record<string, number> = {
  "../legal/PrivacyPolicyPage.tsx": 1,
  "../student/HomeworkPage.tsx": 1,
  "../tutor/AssignmentDetailPage.tsx": 1,
  "../tutor/ReviewQueuePage.tsx": 1,
  "../tutor/SyllabusOutline.tsx": 1,
  "../tutor/student/ProgressTab.tsx": 1,
};

/** Every string of classes that fills with the quiet grey, sets a text colour and
    is label-sized: a tone on its own, or small padding on both sides. Fills that
    are only for hover, or half-strength, are something else. Cut at every quote
    and at `${ }`, not matched in pairs: a tone inside a template, or after an
    apostrophe in the text, would be read as part of something longer. */
function greyLabels(code: string): string[] {
  return code
    .split(/["'`]|\$\{|\}/)
    .map((classes) => classes.trim().split(/\s+/))
    .filter(
      (c) =>
        c.includes("bg-surface-muted") &&
        c.some((x) => /^text-ink-\d+$/.test(x)) &&
        (c.length === 2 || c.some((x) => /^px-(1|1\.5|2|2\.5)$/.test(x))),
    )
    .map((c) => c.join(" "));
}

test("a grey label is a tag, never a state", () => {
  expect(Object.keys(sources).length).toBeGreaterThan(100);
  const found = Object.fromEntries(
    Object.entries(sources)
      .map(([file, code]) => [file, greyLabels(code).length] as const)
      .filter(([, count]) => count > 0),
  );
  expect(found).toEqual(TAGS);
});

test("the check sees a grey label however it is written", () => {
  for (const code of [
    `{ label: "Closed", tone: "bg-surface-muted text-ink-700" }`,
    `<span className="ml-2 rounded-md bg-surface-muted px-2 py-0.5 text-xs text-ink-500">`,
    "className={`text-ink-500 px-1.5 bg-surface-muted ${size}`}",
    `const tone = 'text-ink-700 bg-surface-muted'`,
    'className={`text-xs ${done ? "bg-surface-muted text-ink-700" : ""}`}',
    `<p>Didn't</p><span className="px-2 bg-surface-muted text-ink-700">Can't</span>`,
  ])
    expect(greyLabels(code), code).toHaveLength(1);
  expect(greyLabels(`<a className="px-2 text-ink-500 hover:bg-surface-muted">`)).toEqual([]);
});
