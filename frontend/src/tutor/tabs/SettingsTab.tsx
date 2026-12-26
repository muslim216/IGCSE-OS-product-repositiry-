import { DeleteClass } from "../DeleteClass";
import GroupDetails from "../GroupDetails";
import { useGroupContext } from "../GroupLayout";
import { PlainSection, useFollowHash } from "../SectionedPage";
import TaughtBeforeEditor from "../TaughtBeforeEditor";

/** What belongs to the class rather than to its work, as on the once-built
 *  board: its details (days, subject, calendar), where it was up to when it
 *  joined Avora, and deleting it. "What Avora does" per class comes with T-118. */
export default function SettingsTab() {
  const { group, groupId } = useGroupContext();
  // The Setup checklist links to #taught-before; follow it so the section scrolls
  // into view and takes focus.
  useFollowHash();
  return (
    <div className="max-w-[60rem] space-y-8">
      <GroupDetails groupId={groupId} subject={group.subject} />
      <PlainSection id="taught-before" label="Where is this class up to?">
        <TaughtBeforeEditor groupId={groupId} subjectId={group.subject.id} />
      </PlainSection>
      <DeleteClass groupId={groupId} name={group.name} />
    </div>
  );
}
