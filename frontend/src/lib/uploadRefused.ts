/** A selection the server would refuse, caught before sending. The message is
    for the student: it names the file and the limit. Kept apart from the
    upload hook so `errors.ts` can recognise it without importing React code. */
export class UploadRefused extends Error {}

export function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/** The student left the page while their photos were still going. Not a cancel:
    they did not ask for it, so the page they come back to has to say so. */
export class LeftWhileSending extends Error {}
