import ClassOverviewPanel from "../ClassOverview";
import GroupAnalyticsPage from "../GroupAnalyticsPage";
import { useGroupContext } from "../GroupLayout";
import { SyllabusCoverage } from "../SyllabusCoverage";

/** How the class is doing: the headline, then the figures behind it, then the
 *  syllabus with the topics the class is weakest on. */
export default function ResultsTab() {
  const { groupId } = useGroupContext();
  return (
    <div className="space-y-6">
      <ClassOverviewPanel groupId={groupId} />
      <GroupAnalyticsPage />
      <SyllabusCoverage />
    </div>
  );
}
