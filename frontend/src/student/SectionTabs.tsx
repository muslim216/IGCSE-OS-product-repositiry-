import { Outlet } from "react-router-dom";
import { Tabs, type TabItem } from "../components/ui";

/** One menu destination that holds several pages: a row of links to them, above
 *  whichever is open. Each keeps its own address, so old links still land, and
 *  only the open one loads its list. A single piece of work (a homework, a paper
 *  being sat) is outside this, with nothing above it to wander off to. */
export default function SectionTabs({
  label,
  items,
}: Readonly<{ label: string; items: TabItem[] }>) {
  return (
    <>
      <Tabs label={label} items={items} className="mb-6 max-w-3xl" />
      <Outlet />
    </>
  );
}
