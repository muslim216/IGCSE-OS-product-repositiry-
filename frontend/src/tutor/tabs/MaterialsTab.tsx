import { GroupResourcesPanel } from "../GroupResourcesPanel";
import { useGroupContext } from "../GroupLayout";

export default function MaterialsTab() {
  const { groupId } = useGroupContext();
  return <GroupResourcesPanel groupId={groupId} />;
}
