import type { ReactNode } from "react";
import type { LibraryRow } from "./rows";

const COLUMNS = ["Name", "Subject and chapter", "Questions", "Mark scheme", "Used in"];

/** A cell of the table that, on a small screen, is a labelled line of the row's
 *  own block. One that does not apply is blank to look at and said to a screen
 *  reader; on a small screen it is left out, label and all. */
function Fact({
  label,
  wide = false,
  oneLine = false,
  children,
}: Readonly<{ label: string; wide?: boolean; oneLine?: boolean; children: ReactNode }>) {
  const applies = children !== undefined;
  return (
    <td
      className={`py-3 pr-4 align-top last:pr-0 max-lg:p-0 ${wide ? "max-lg:col-span-2" : ""} ${
        oneLine ? "lg:whitespace-nowrap" : ""
      } ${applies ? "" : "max-lg:hidden"}`}
    >
      <span className="block text-[13px] text-ink-500 lg:hidden">{label}</span>
      {applies ? children : <span className="sr-only">Does not apply</span>}
    </td>
  );
}

/** Everything in the Library, one line each. `subjectName` answers in words for a
 *  subject that is still loading, did not load or is not one of the tutor's. */
export default function LibraryTable({
  rows,
  subjectName,
}: Readonly<{ rows: LibraryRow[]; subjectName: (id: number) => string }>) {
  return (
    <table className="w-full text-left text-sm text-ink-900 max-lg:block">
      <caption className="sr-only">Your teaching material</caption>
      <thead className="max-lg:sr-only">
        <tr className="text-[13px] text-ink-500">
          {COLUMNS.map((name) => (
            <th
              key={name}
              scope="col"
              className="py-2 pr-4 font-medium whitespace-nowrap last:pr-0"
            >
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-lg:block">
        {rows.map((row) => (
          <tr
            key={row.key}
            className="border-t border-line max-lg:grid max-lg:grid-cols-2 max-lg:gap-x-4 max-lg:gap-y-2.5 max-lg:py-4"
          >
            <th
              scope="row"
              className="py-3 pr-4 align-top font-normal max-lg:col-span-2 max-lg:p-0 lg:w-[32%]"
            >
              {/* A long name in a button is centred by the browser. */}
              <span data-name className="block [overflow-wrap:anywhere] [&>button]:text-left">
                {row.name}
              </span>
              <span className="block text-[13px] text-ink-500">{row.about}</span>
            </th>
            <Fact label="Subject and chapter" wide>
              <span className="block [overflow-wrap:anywhere]">{subjectName(row.subjectId)}</span>
              {row.chapter && (
                <span className="block text-[13px] text-ink-500 [overflow-wrap:anywhere]">
                  {row.chapter}
                </span>
              )}
            </Fact>
            <Fact label="Questions" oneLine>
              {row.questions}
            </Fact>
            <Fact label="Mark scheme">{row.scheme}</Fact>
            <Fact label="Used in" wide>
              {row.usedIn}
            </Fact>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
