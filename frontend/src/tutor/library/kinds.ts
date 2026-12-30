/** What the Library lists, in the order it lists them. The keys are the words in
 *  the address (`?kind=past-papers`). */
export const KINDS = ["classifieds", "past-papers", "tests", "files", "recordings"] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABEL: Record<Kind, string> = {
  classifieds: "Classifieds",
  "past-papers": "Past papers",
  tests: "Tests",
  files: "Files",
  recordings: "Recordings",
};

/** The same words inside a sentence. */
export const kindWords = (kind: Kind) => KIND_LABEL[kind].toLowerCase();

export const kindFrom = (raw: string | null): Kind | null => KINDS.find((k) => k === raw) ?? null;
