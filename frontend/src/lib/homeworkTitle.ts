/**
 * A title a student can read, suggested from the name of the file a tutor chose.
 * "CH-01_HW_Q copy.pdf" becomes "CH 01 HW Q". Only a suggestion: the tutor sees
 * it in the title box and can change it.
 *
 * A name that says nothing about the paper (a phone's "IMG_4021", a scanner's
 * "Scan 12") suggests nothing, so the box stays empty rather than offering it.
 */
const SAYS_NOTHING =
  /^(img|image|dsc|scan|scanned|photo|screenshot|document|untitled|file)?[\s\d.]*$/i;

export function suggestTitle(fileName: string): string {
  const title = fileName
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/_+/g, " ")
    // A dash joining two words is a space; one between numbers ("2023-2024") or
    // with spaces round it ("Bonding - homework") is the tutor's own.
    .replace(/(?<=[A-Za-z])-(?=\w)|(?<=\w)-(?=[A-Za-z])/g, " ")
    .replace(/\s*\(\d+\)\s*$/, "")
    .replace(/\s+copy(\s+\d+)?\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return SAYS_NOTHING.test(title) ? "" : title.slice(0, 255);
}
