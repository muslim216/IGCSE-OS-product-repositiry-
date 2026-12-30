import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import RenameStudent from "../RenameStudent";
import StudentContacts from "../StudentContacts";
import LinkedParents from "../../components/LinkedParents";
import DownloadChildData from "../../components/DownloadChildData";
import DeleteChildData from "../../components/DeleteChildData";
import { SectionCard, SectionHeader } from "../../components/ui";
import { followTarget, hashTarget } from "../SectionedPage";

/** Where the bell and the message about a parent's request link to (`undo_path` in
 *  services/notifications/deletion.py). */
const DELETE_DATA = "delete-data";

// Every account and destructive control lives here and nowhere else.
export default function AboutTab({
  studentId: sid,
  name,
}: Readonly<{ studentId: number; name: string }>) {
  const { hash, key } = useLocation();
  const queryClient = useQueryClient();
  // Keyed on the visit and not only the hash, so pressing the same line in the
  // bell again lands here again. Asked afresh, because the request may be newer
  // than this page.
  useEffect(() => {
    if (hashTarget(hash) !== DELETE_DATA) return;
    void queryClient.invalidateQueries({ queryKey: ["erasure", "tutor", sid] });
    return followTarget(DELETE_DATA);
  }, [hash, key, sid, queryClient]);

  return (
    <div className="space-y-6">
      <RenameStudent studentId={sid} name={name} />

      {/* Where this learner and their parents are reached; each address is
          confirmed here before anything is sent to it (threat review F5). */}
      <StudentContacts studentId={sid} />

      <LinkedParents studentId={sid} />

      <SectionCard>
        <SectionHeader
          title="Download this student's data"
          description="Everything Avora holds about them, with their uploaded pages, as a ZIP. Kept for seven days."
        />
        <div className="mt-4">
          <DownloadChildData key={sid} asker="tutor" studentId={sid} name={name} />
          {/* The height keeps room for Undo while it loads: nothing below this
              moves it, so the page would not scroll again when it appeared. */}
          <section
            id={DELETE_DATA}
            aria-label="Delete this student's data"
            tabIndex={-1}
            className="mt-4 min-h-24 scroll-mt-20 outline-none"
          >
            <DeleteChildData key={sid} asker="tutor" studentId={sid} name={name} />
          </section>
        </div>
      </SectionCard>
    </div>
  );
}
