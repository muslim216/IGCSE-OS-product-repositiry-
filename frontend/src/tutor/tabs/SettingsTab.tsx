import { Link } from "react-router-dom";
import { buttonClasses } from "../../components/controls";
import { SectionCard } from "../../components/ui";
import { DeleteClass } from "../DeleteClass";
import { useGroupContext } from "../GroupLayout";
import { PlainSection, useFollowHash } from "../SectionedPage";
import TaughtBeforeEditor from "../TaughtBeforeEditor";

/** What belongs to the class rather than to its work: where it was up to when it
 *  joined Avora, its days and exam dates, and deleting it. */
export default function SettingsTab() {
  const { group, groupId } = useGroupContext();
  // The Setup checklist links to #taught-before; follow it so the section scrolls
  // into view and takes focus.
  useFollowHash();
  return (
    <div className="space-y-8">
      <PlainSection id="taught-before" label="Where is this class up to?">
        <TaughtBeforeEditor groupId={groupId} subjectId={group.subject.id} />
      </PlainSection>
      <SectionCard className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium text-ink-900">Lesson days, exam dates and holidays</h2>
          <p className="mt-1 text-sm text-ink-500">They sit with the plan they shape.</p>
        </div>
        <Link
          to={`/tutor/groups/${groupId}/plan?settings=1`}
          className={buttonClasses("secondary", "sm")}
        >
          Open plan settings
        </Link>
      </SectionCard>
      <DeleteClass groupId={groupId} name={group.name} />
    </div>
  );
}
