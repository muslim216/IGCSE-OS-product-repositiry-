import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

/* An element rule outside any @layer beats every Tailwind class, however
   specific. It happened twice: a heading kept its old weight, and a border its
   old colour, with the class on screen doing nothing and no test to say so
   (T-091). Element defaults go in `@layer base`, where a class can win.

   The class rules above them are unlayered on purpose (UX-1), so this only
   looks at selectors that name a bare element. */

/** The ones here before this check. Adding to it means no class can ever
    override that element, so a new default belongs in `@layer base` instead. */
const ALLOWED = new Set(
  (
    "html|html:has(.lp)|body|h1|h2|h3|ul|button|summary|details > summary|" +
    "input|select|textarea|input::placeholder|textarea::placeholder"
  ).split("|"),
);

function unlayeredElementRules(css: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let head = "";
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (ch === "{") {
      if (depth === 0) found.push(...head.split(",").map((s) => s.trim()));
      depth += 1;
      head = "";
    } else if (ch === "}") {
      depth -= 1;
      head = "";
    } else if (ch === ";") head = "";
    else head += ch;
  }
  return found.filter((s) => /^[a-z][a-z0-9]*(?=$|[\s:.#[>+~])/.test(s));
}

test("no new element rule in index.css sits outside a layer", () => {
  const css = readFileSync(resolve(__dirname, "../index.css"), "utf8");
  expect(unlayeredElementRules(css).filter((s) => !ALLOWED.has(s))).toEqual([]);
});

test("the check sees what it is meant to see", () => {
  const css = "h3 { x: 1 } .a, p > b { x: 1 } @layer base { h4 { x: 1 } } .card h5 { x: 1 }";
  expect(unlayeredElementRules(css)).toEqual(["h3", "p > b"]);
});
