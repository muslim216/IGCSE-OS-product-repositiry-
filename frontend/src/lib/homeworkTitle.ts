/**
 * A title a student can read, suggested from the name of the file a tutor chose.
 * "CH-01_HW_Q copy.pdf" becomes "CH 01 HW Q". Only a suggestion: the tutor sees
 * it in the title box and can change it.
 *
 * A name that says nothing about the paper (a phone's "IMG_4021", a Mac's
 * "Screenshot 2026-12-20 at 10.30") suggests nothing, so the box stays empty
 * rather than offering it.
 */
const NAMED_BY_A_DEVICE = new Set(
  "img image dsc scan scanned photo screenshot document untitled file".split(" "),
);

/** The files the picker takes. Anything else after a dot is part of the name. */
const FILE_ENDING = /\.(pdf|jpe?g|png|webp|heic|heif)$/i;

const isNumber = (word: string) => /^[\p{Nd}\p{P}]+$/u.test(word);
const isStamp = (word: string) => /\d/.test(word) || word === "at";

/** The words of the name. Word by word, so a tutor's own spacing and a dash
    between two numbers ("2023-2024") or on its own ("Bonding - homework") stay,
    and a dash joining words ("CH-01-HW") is a space. */
function wordsOf(name: string): string[] {
  return name
    .replaceAll("_", " ")
    .split(/\s/)
    .flatMap((word) => {
      const parts = word.split("-").filter(Boolean);
      return parts.every(isNumber) ? [word] : parts;
    })
    .filter(Boolean);
}

function saysNothing([first = "", ...rest]: string[]): boolean {
  if (first === "" || isNumber(first)) return rest.every(isNumber);
  return NAMED_BY_A_DEVICE.has(first.toLowerCase().replaceAll(/\d/g, "")) && rest.every(isStamp);
}

export function suggestTitle(fileName: string): string {
  const words = wordsOf(fileName.replace(FILE_ENDING, ""));
  // What a computer adds to a second copy: "(1)", "copy", "copy 2".
  if (/^\(\d+\)$/.test(words.at(-1) ?? "")) words.pop();
  const copyAt = words.length - (isNumber(words.at(-1) ?? "") ? 2 : 1);
  if (copyAt > 0 && words[copyAt].toLowerCase() === "copy") words.splice(copyAt);

  return saysNothing(words) ? "" : words.join(" ").slice(0, 255);
}
