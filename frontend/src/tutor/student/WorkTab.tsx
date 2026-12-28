import { ReportsPanel } from "../../components/ReportsPanel";
import { EarlierAttempts } from "../EarlierAttempts";
import { HomeworkTable } from "./StudentHomework";

export default function WorkTab({ studentId }: Readonly<{ studentId: number }>) {
  return (
    <div className="space-y-6">
      <HomeworkTable studentId={studentId} />
      <EarlierAttempts studentId={studentId} />
      <ReportsPanel studentId={studentId} audiences={["student", "tutor", "parent"]} />
    </div>
  );
}
