/**
 * A title a student can read, suggested from the name of the file a tutor chose.
 * "CH-01_HW_Q copy.pdf" becomes "CH 01 HW Q". Only a suggestion: the tutor sees
 * it in the title box and can change it.
 *
 * A name that says nothing about the paper (a phone's "IMG_4021", a scanner's
 * "Scan 12") suggests nothing, so the box stays empty rather than offering it.
 */
const SAYS_NOTHING = new Set(
  "img image dsc scan scanned photo screenshot document untitled file".split(" "),
);

const isNumber = (word: string) => /^[\d.]+$/.test(word);

/** The words of the name. Word by word, so a tutor's own spacing and a dash
    between two numbers ("2023-2024") or on its own ("Bonding - homework") stay,
    and a dash joining words ("CH-01-HW") is a space. */
function wordsOf(name: string): string[] {
  return name
    .replaceAll("_", " ")
    .split(/\s/)
    .flatMap((word) => {
      const parts = word.split("-").filter(Boolean);
      return parts.length === 0 || parts.every(isNumber) ? [word] : parts;
    })
    .filter(Boolean);
}

export function suggestTitle(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const words = wordsOf(dot > 0 ? fileName.slice(0, dot) : fileName);
  // What a computer adds to a second copy: "(1)", "copy", "copy 2".
  if (/^\(\d+\)$/.test(words.at(-1) ?? "")) words.pop();
  const copyAt = words.length - (isNumber(words.at(-1) ?? "") ? 2 : 1);
  if (copyAt > 0 && words[copyAt].toLowerCase() === "copy") words.splice(copyAt);

  const first = words[0]?.toLowerCase().replace(/\d+$/, "") ?? "";
  const rest = words.slice(1);
  const nothing = (first === "" || SAYS_NOTHING.has(first)) && rest.every(isNumber);
  return nothing ? "" : words.join(" ").slice(0, 255);
}
