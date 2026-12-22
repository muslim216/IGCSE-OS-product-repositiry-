import { Link } from "react-router-dom";
import { buttonClasses } from "../../components/controls";
import ClassOverviewPanel from "../ClassOverview";
import { useGroupContext } from "../GroupLayout";
import { SyllabusCoverage } from "../SyllabusCoverage";

/** How the class is doing: the figures, its students and weak topics, then the
 *  syllabus, then the ways on to the reports. */
export default function ResultsTab() {
  const { group, groupId } = useGroupContext();
  return (
    <div className="space-y-8">
      <ClassOverviewPanel groupId={groupId} subjectId={group.subject.id} />
      <SyllabusCoverage />
      {/* The only way in to the class report and to readiness across classes,
          neither of which has a menu entry. Outside the panels, so a slow or
          failed load does not take it away. */}
      <nav aria-label="Reports" className="flex flex-wrap gap-2">
        <Link to={`/tutor/reports/${groupId}`} className={buttonClasses("secondary")}>
          Class report
        </Link>
        <Link to="/tutor/readiness" className={buttonClasses("secondary")}>
          Readiness across classes
        </Link>
      </nav>
    </div>
  );
}
