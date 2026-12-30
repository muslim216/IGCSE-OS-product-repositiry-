import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import { Button } from "../../components/controls";

/** The places that already add things. Nothing is uploaded from here. */
const PLACES = [
  { to: "/tutor/classes", label: "A classified", where: "While you set homework in a class" },
  { to: "/tutor/past-papers", label: "A past paper", where: "In Past papers" },
  { to: "/tutor/booklets", label: "A booklet of past papers", where: "Split in Booklets" },
  { to: "/tutor/mocks", label: "A mock", where: "In Mocks and tests" },
  { to: "/tutor/classes", label: "A file or recording", where: "In a class's Materials tab" },
];

/** A disclosure, not a menu: plain links reached with Tab, so no `aria-haspopup`,
 *  which would promise arrow keys (as in ActivityMenu). */
export default function UploadMenu() {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={wrapper}
      className="relative"
      onBlur={(e) => {
        // Tabbing out of the last link closes it, or it would cover the table.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <Button
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        Upload
        <ChevronDown aria-hidden className="h-4 w-4" />
      </Button>
      {open && (
        <ul
          id={panelId}
          className="absolute left-0 z-20 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-md border border-line bg-surface py-1 text-sm shadow-lg sm:left-auto sm:right-0"
        >
          {PLACES.map((p) => (
            <li key={p.label}>
              <Link to={p.to} className="block px-4 py-2.5 hover:bg-surface-muted">
                <span className="block font-medium text-ink-900">{p.label}</span>
                <span className="block text-[13px] text-ink-500">{p.where}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
