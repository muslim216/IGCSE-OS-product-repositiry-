import { expect, test } from "vitest";

/* A state is a coloured word, not a filled label (T-100). index.css strips the
   fill and side padding from the green, amber and red tones. The quiet grey has
   other uses, so it is not stripped, and a state given it is the one pill left in
   a list of words. Tags, such as a topic's name, may keep the grey: they write it
   in their own className, never as a tone held in a map. */

const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../test/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});

test("no state's tone is a grey fill", () => {
  expect(Object.keys(sources).length).toBeGreaterThan(100);
  const filled = Object.entries(sources).flatMap(([file, code]) =>
    [...code.matchAll(/^.*(?<!className=)"bg-surface-muted text-ink-\d+".*$/gm)].map(
      ([line]) => `${file}: ${line.trim()}`,
    ),
  );
  expect(filled).toEqual([]);
});
