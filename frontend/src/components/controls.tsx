import {
  cloneElement,
  forwardRef,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import type { UploadPhase, UploadState } from "../lib/photoUpload";
import { FileText, Loader2, Upload } from "lucide-react";

/* Form and action primitives. Before these existed every page hand-rolled its
   own button and input classes — ten variants of the primary button alone —
   so the same action looked different from one screen to the next. Pages
   compose these instead of restating the classes. */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-brand-600 text-canvas hover:bg-brand-700",
  // `avora-control` carries the edge colour — see index.css for why a
  // `border-line-control` utility cannot.
  secondary: "avora-control border bg-surface text-ink-900 hover:bg-surface-muted",
  // `avora-btn-flat`: no hover shadow, and a pressed fill instead (index.css).
  ghost: "avora-btn-flat text-ink-700 hover:bg-surface-muted hover:text-ink-900",
  danger: "bg-risk-600 text-canvas hover:opacity-90",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 px-3 text-sm",
  md: "h-10 gap-2 px-4 text-sm",
  lg: "h-11 gap-2 px-5 text-[15px]",
};

/** The classes for a button, so a `<Link>` can look like one without nesting. */
export function buttonClasses(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  extra = "",
): string {
  // `avora-btn` carries the hover lift, the press and their timings (index.css).
  return `avora-btn inline-flex shrink-0 items-center justify-center rounded-md font-medium disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks a second click while a request is in flight. */
  loading?: boolean;
};

/** Forwards its ref, so a page can move focus to a button it just revealed. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    className = "",
    children,
    disabled,
    type = "button",
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClasses(variant, size, className)}
      {...rest}
    >
      {loading && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
});

const CONTROL =
  "avora-control rounded-md border bg-surface px-3 text-sm text-ink-900 placeholder:text-ink-500 disabled:cursor-not-allowed disabled:bg-surface-muted";

/**
 * Default sizing a caller can override. Without tailwind-merge, two width
 * utilities on one element resolve by their order in the generated CSS, not
 * the order written — so `w-full` from here could silently beat a caller's
 * `w-24`. A default is dropped only when the caller supplies the same
 * dimension unprefixed. A responsive `sm:w-24` overrides nothing below `sm`,
 * so `w-full` stays for small screens (Tailwind emits the variant later, so it
 * still wins from `sm` up) — and because a match must start with the
 * dimension, neither a variant nor `min-h-*` / `max-w-*` is mistaken for one.
 */
function sized(defaults: string, className: string): string {
  const has = (prefix: string) => className.split(/\s+/).some((c) => c.startsWith(prefix));
  return defaults
    .split(" ")
    .filter((d) => {
      if (d.startsWith("w-")) return !has("w-");
      if (d.startsWith("min-h-")) return !has("min-h-");
      if (d.startsWith("h-")) return !has("h-");
      return true;
    })
    .join(" ");
}

export const inputClasses = `h-10 w-full ${CONTROL}`;

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input className={`${sized("h-10 w-full", className)} ${CONTROL} ${className}`} {...rest} />
  );
}

/** `avora-select` (index.css) draws the chevron that `appearance-none` removes. */
export function Select({ className = "", ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`${sized("h-10 w-full", className)} avora-select appearance-none pr-9 ${CONTROL} ${className}`}
      {...rest}
    />
  );
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={`${sized("min-h-[5rem] w-full", className)} resize-y py-2 ${CONTROL} ${className}`}
      {...rest}
    />
  );
}

/**
 * A labelled form field. The label is tied to its control by id, so clicking
 * the label focuses the field and a screen reader announces it — before this,
 * most forms had a visual label with nothing connecting it to the input.
 */
export function Field({
  label,
  hint,
  error,
  optional,
  className = "",
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  className?: string;
  children: ReactElement<{ id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }>;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  // The control's own description and invalid state are kept, not replaced:
  // cloneElement overwrites a prop it is given, so passing only the Field's
  // ids would silently drop whatever the caller had already wired up. The hint
  // is only referenced while it is rendered — an error replaces it below.
  const describedBy = [
    children.props["aria-describedby"],
    hint && !error ? hintId : null,
    error ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ");
  const control = isValidElement(children)
    ? cloneElement(children, {
        id: children.props.id ?? id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error ? true : children.props["aria-invalid"],
      })
    : children;
  return (
    <div className={className}>
      <label htmlFor={children.props.id ?? id} className="block text-sm font-medium text-ink-900">
        {label}
        {optional && <span className="ml-1 font-normal text-ink-500">(optional)</span>}
      </label>
      <div className="mt-1.5">{control}</div>
      {hint && !error && (
        <p id={hintId} className="mt-1.5 text-xs text-ink-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-xs text-risk-600">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A file picker that looks like part of the product rather than the browser's
 * "Choose File · No file chosen". The real input stays in the DOM (visually
 * hidden, still focusable through the label) so keyboard and screen-reader use
 * is unchanged.
 *
 * With `multiple` each choice adds to the last. A phone's camera gives one photo
 * at a time, so replacing the choice would hand in only the last page.
 */
export function FileInput({
  accept,
  multiple,
  initial = [],
  onFiles,
  prompt = "Choose a file",
  hint,
  id,
  disabled,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
}: {
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  accept?: string;
  multiple?: boolean;
  /** Files chosen before, listed as if just added. Read once, on mount. */
  initial?: File[];
  onFiles: (files: File[]) => void;
  prompt?: string;
  hint?: string;
  id?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>(initial);
  const fallbackId = useId();
  const inputId = id ?? fallbackId;

  function update(next: File[]) {
    setFiles(next);
    onFiles(next);
  }

  function choose(input: HTMLInputElement) {
    const chosen = Array.from(input.files ?? []);
    if (!multiple) {
      update(chosen);
      return;
    }
    // Emptied so a page taken out can be chosen again: the browser reports no
    // change when the same file is picked twice in a row.
    input.value = "";
    const next = [...files];
    for (const file of chosen) {
      if (!next.some((kept) => sameFile(file, kept))) next.push(file);
    }
    if (next.length > files.length) update(next);
  }

  function remove(file: File) {
    update(files.filter((f) => f !== file));
    // The button that had focus has gone.
    ref.current?.focus();
  }

  const picked = multiple ? "Add another file" : files[0]?.name;
  return (
    <div className="space-y-2">
      <label
        htmlFor={inputId}
        className={`avora-control flex min-h-10 cursor-pointer items-center gap-3 rounded-md border border-dashed bg-surface px-3 py-2 text-sm transition-colors hover:bg-brand-50 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600 ${disabled ? "pointer-events-none opacity-50" : ""}`}
      >
        <Upload aria-hidden className="h-4 w-4 shrink-0 text-brand-600" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink-900">
            {files.length === 0 ? prompt : picked}
          </span>
          {hint && <span className="block text-xs text-ink-500">{hint}</span>}
        </span>
        <input
          ref={ref}
          id={inputId}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          className="sr-only"
          onChange={(e) => choose(e.target)}
        />
      </label>
      {multiple && (
        <>
          {/* Mounted before the first file, or its text is often not read out. */}
          <output className="block text-sm text-ink-700 empty:sr-only">
            {files.length > 0 && `${files.length} ${files.length === 1 ? "file" : "files"} added`}
          </output>
          {files.length > 0 && (
            <ol className="divide-y divide-line rounded-md border border-line bg-surface">
              {files.map((file, i) => (
                <li
                  key={`${file.name}-${file.size}-${file.lastModified}`}
                  className="flex items-center gap-3 pl-3 text-sm"
                >
                  <span className="tabular-nums text-ink-500">{i + 1}</span>
                  <FileThumb file={file} />
                  <span className="min-w-0 flex-1 truncate text-ink-900">{file.name}</span>
                  <Button
                    variant="ghost"
                    size="lg"
                    disabled={disabled}
                    aria-label={`Remove file ${i + 1}, ${file.name}`}
                    onClick={() => remove(file)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

/** Three times its size on the page, for a sharp phone screen. */
const THUMB_WIDTH = 120;

/** The photo itself, small, so a student can see which page is which: a phone
    calls every one "image.jpg". A PDF, or a photo this browser cannot show, gets
    a page icon. Decorative, since the name is beside it. */
function FileThumb({ file }: Readonly<{ file: File }>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!file.type.startsWith("image/") || !("createImageBitmap" in window)) return;
    let gone = false;
    createImageBitmap(file, { resizeWidth: THUMB_WIDTH }).then(
      (small) => {
        const el = canvas.current;
        if (el && !gone) {
          // Sized here too, in case a browser ignores the width asked for: ten
          // camera photos must not stay in memory full size.
          el.width = THUMB_WIDTH;
          el.height = Math.round((small.height / small.width) * THUMB_WIDTH);
          el.getContext("2d")?.drawImage(small, 0, 0, el.width, el.height);
          setDrawn(true);
        }
        small.close();
      },
      () => {
        // A photo this browser cannot read keeps the page icon.
      },
    );
    return () => {
      gone = true;
      setDrawn(false);
    };
  }, [file]);
  return (
    <span
      aria-hidden
      className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded border border-line text-ink-500"
    >
      <canvas ref={canvas} hidden={!drawn} className="h-full w-full object-cover" />
      {!drawn && <FileText className="h-4 w-4" />}
    </span>
  );
}

/** The same photo picked twice. Names alone would not do: a phone's camera calls
    every photo "image.jpg". */
function sameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

/** The bar and Cancel for one upload. No number until the browser reports one,
    and no Cancel once every byte is sent: the server is then committing the
    hand-in, and aborting would only leave the student unsure whether it
    counted (they would send it again). */
const PHASE_LABEL: Record<Exclude<UploadPhase, "idle">, string> = {
  preparing: "Getting your photos ready…",
  sending: "Sending…",
  processing: "Processing…",
  reconnecting: "Reconnecting…",
};

// A native <progress> has the progressbar role built in. Only a known value
// gets the custom bar; with none it keeps the browser's own indeterminate look.
const KNOWN_BAR =
  "h-2 w-full appearance-none overflow-hidden rounded-full border-0 bg-surface-muted " +
  "[&::-webkit-progress-bar]:bg-surface-muted [&::-webkit-progress-value]:bg-brand-600 " +
  "[&::-moz-progress-bar]:bg-brand-600";

// Indeterminate (preparing/processing/reconnecting/awaiting the first byte
// count): same flattened track so iOS draws no stock bar, and a pulse that
// stays still under reduced motion.
const WAITING_BAR =
  "h-2 w-full appearance-none overflow-hidden rounded-full border-0 bg-surface-muted " +
  "[&::-webkit-progress-bar]:bg-surface-muted motion-safe:animate-pulse";

export function UploadProgress({
  phase,
  percent,
  onCancel,
}: Readonly<{
  phase: UploadPhase;
  percent: number | null;
  onCancel: () => void;
}>) {
  const labelId = useId();
  if (phase === "idle") return null;
  const label = PHASE_LABEL[phase];
  const known = phase === "sending" && percent !== null;
  // Processing has no honest number: 100 would be read out as "done".
  const value = known ? percent : undefined;
  const spoken = known ? `${percent} percent sent` : label.replace("…", "");
  return (
    <div className="space-y-2" data-testid="upload-progress">
      <div className="flex items-center justify-between text-sm text-ink-700">
        <span id={labelId}>{label}</span>
        {known && (
          <span aria-hidden className="tabular-nums">
            {percent}%
          </span>
        )}
      </div>
      {phase !== "preparing" && (
        <progress
          aria-labelledby={labelId}
          aria-valuetext={spoken}
          max={100}
          value={value}
          className={value === undefined ? WAITING_BAR : KNOWN_BAR}
        />
      )}
      {phase !== "processing" && (
        <Button type="button" variant="ghost" size="lg" onClick={onCancel}>
          Cancel upload
        </Button>
      )}
    </div>
  );
}

/** Everything a hand-in form shows about its upload, in one place: a polite
    status region that is always mounted (a region added with its text already
    in it is often not announced), the bar, a blocking error, and the cancel
    note. */
export function UploadStatus({ up, error }: Readonly<{ up: UploadState; error: string | null }>) {
  return (
    <>
      <output className="sr-only">{up.announcement}</output>
      {error && (
        <p role="alert" className="text-sm text-risk-600">
          {error}
        </p>
      )}
      {up.cancelled && !error && (
        <p className="text-sm text-ink-700">
          Upload cancelled. Your files are still here. Press the button to send them again.
        </p>
      )}
      <UploadProgress phase={up.phase} percent={up.percent} onCancel={up.cancel} />
    </>
  );
}
