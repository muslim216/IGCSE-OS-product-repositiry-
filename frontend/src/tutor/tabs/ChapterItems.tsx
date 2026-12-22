import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import type { ChapterGroup } from "../plan/byChapter";

/** What kind of thing a row is: its round mark says so before its words do. */
export type ItemKind = "homework" | "test" | "material" | "unset";

const MARK: Record<ItemKind, string> = {
  homework: "bg-brand-600 text-white",
  test: "bg-remark-600 text-white",
  material: "bg-ink-500 text-white",
  // Not out to students yet: an outline, not a fill.
  unset: "border-[1.5px] border-dashed border-line-control bg-surface text-ink-500",
};

export interface ItemStat {
  value: string;
  label: string;
  /** A count the tutor should act on is in the accent colour. */
  urgent?: boolean;
}

export interface ChapterItem {
  key: string | number;
  kind: ItemKind;
  title: string;
  meta: string;
  stats?: ItemStat[];
  /** The page in the app the row opens; a row without one is not a link. */
  to?: string;
  /** One quiet action at the row's end, such as Remove. */
  action?: ReactNode;
}

function Row({ item }: Readonly<{ item: ChapterItem }>) {
  // The whole row is the link (a stretched link), so a row's own action button
  // stays a separate control rather than a button inside a link.
  const stretched =
    "font-medium text-ink-900 after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";
  return (
    <li
      className={`relative grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3.5 border-b border-line px-2 py-3 sm:gap-4 ${item.to ? "focus-within:bg-brand-50 hover:bg-surface-muted" : ""}`}
    >
      <span
        aria-hidden
        className={`inline-flex h-[38px] w-[38px] items-center justify-center rounded-full ${MARK[item.kind]}`}
      >
        <FileText className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0">
        {item.to ? (
          <Link to={item.to} className={stretched}>
            {item.title}
          </Link>
        ) : (
          <span className="font-medium text-ink-900">{item.title}</span>
        )}
        <span className="block text-[13px] text-ink-500">{item.meta}</span>
      </span>
      <span className="flex items-center gap-4 text-[13px] text-ink-500 tabular-nums">
        {item.stats?.map((s) => (
          <span key={s.label} className="text-right">
            <b
              className={`block text-base font-semibold ${s.urgent ? "text-brand-600" : "text-ink-900"}`}
            >
              {s.value}
            </b>
            {s.label}
          </span>
        ))}
        {item.action && <span className="relative z-10">{item.action}</span>}
      </span>
    </li>
  );
}

/** A class's homework, tests or materials as on the once-built board: the main
 *  action first, a chapter filter, then each chapter with its items, newest
 *  first. With no plan there are no chapters, so the items are one list. */
export function ChapterItems<T>({
  groups,
  toItem,
  action,
  label,
}: Readonly<{
  groups: ChapterGroup<T>[];
  toItem: (item: T) => ChapterItem;
  /** The tab's one main action, shown first and large. */
  action: ReactNode;
  /** "Homework", "Tests": names the list for screen readers. */
  label: string;
}>) {
  const [chapter, setChapter] = useState("all");
  const filterId = useId();
  const named = groups.filter((g) => g.name !== null);
  // A chosen chapter can disappear (its last item removed, or a refetch), so
  // fall back to all of them rather than showing an empty list.
  const active = named.some((g) => g.key === chapter) ? chapter : "all";
  const shown = active === "all" ? groups : groups.filter((g) => g.key === active);
  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {action}
        {named.length > 1 && (
          <div className="flex items-center gap-2">
            <label htmlFor={filterId} className="text-[13px] text-ink-500">
              Chapter
            </label>
            <select
              id={filterId}
              value={active}
              onChange={(e) => setChapter(e.target.value)}
              className="h-9 w-56 rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink-900"
            >
              <option value="all">All chapters</option>
              {named.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {shown.map((g) =>
        g.name === null ? (
          <ul key={g.key} aria-label={label}>
            {g.items.map((item) => {
              const row = toItem(item);
              return <Row key={row.key} item={row} />;
            })}
          </ul>
        ) : (
          <section key={g.key} aria-labelledby={`${filterId}-${g.key}`}>
            <h2
              id={`${filterId}-${g.key}`}
              className="mb-1 flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-900 pb-2 text-lg text-ink-900"
            >
              {g.name}
              {g.sub && (
                <span className="font-sans text-[13px] font-normal text-ink-500">{g.sub}</span>
              )}
            </h2>
            <ul>
              {g.items.map((item) => {
                const row = toItem(item);
                return <Row key={row.key} item={row} />;
              })}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}
