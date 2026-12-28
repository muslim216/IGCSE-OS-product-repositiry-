import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { studentContacts, type Contact, type PersonContacts } from "../../api/notifications";
import { SectionSkeleton } from "../../components/page";
import { SectionCard, SectionHeader } from "../../components/ui";
import { CHANNEL_LABEL, contactState, suppressedLabel } from "../../lib/notifications";
import LoadFailed from "./LoadFailed";

function AddressState({ contact }: Readonly<{ contact: Contact }>) {
  const state = contactState(contact);
  if (state === "ready") return <span className="text-ok-700">Confirmed</span>;
  if (state === "suppressed")
    return <span className="text-risk-600">{suppressedLabel(contact)}</span>;
  return <span className="text-warn-700">Not confirmed yet</span>;
}

function Person({ person }: Readonly<{ person: PersonContacts }>) {
  return (
    <div>
      <p className="text-ink-900">
        <span className="font-medium">{person.name}</span>{" "}
        <span className="text-ink-500">{person.role === "parent" ? "Parent" : "Student"}</span>
      </p>
      {person.contacts.length === 0 ? (
        <p className="text-ink-500">No number or email yet.</p>
      ) : (
        <ul className="mt-1 space-y-1.5">
          {person.contacts.map((c) => (
            <li key={c.id}>
              <span className="sr-only">{CHANNEL_LABEL[c.channel]}: </span>
              <span className="block text-ink-700 [overflow-wrap:anywhere]">{c.address}</span>{" "}
              <AddressState contact={c} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Who is reached about this student: they and their linked parents, each
 *  address and whether it is confirmed. Read only; `change` is where they are
 *  edited. Shares its query with that editor, so the two never disagree. */
export default function ContactBox({
  studentId,
  change,
}: Readonly<{ studentId: number; change: string }>) {
  const people = useQuery({
    queryKey: ["student-contacts", studentId],
    queryFn: () => studentContacts(studentId),
  });

  let body;
  if (people.isPending) {
    body = (
      <div className="mt-3">
        <SectionSkeleton rows={2} label="Loading contact details" />
      </div>
    );
  } else if (people.isError || !Array.isArray(people.data)) {
    // A 200 that isn't the list is a failed load too.
    body = (
      <LoadFailed
        message="The contact details didn't load."
        retrying={people.isFetching}
        onRetry={() => people.refetch()}
      />
    );
  } else {
    body = (
      <div className="mt-3 space-y-4 text-sm">
        {people.data.map((p) => (
          <Person key={p.user_id} person={p} />
        ))}
        {people.data.every((p) => p.role !== "parent") && (
          <p className="text-ink-500">No parent is linked.</p>
        )}
      </div>
    );
  }

  return (
    <SectionCard>
      <SectionHeader
        title="Contact"
        action={
          <Link
            to={change}
            aria-label="Change contact details"
            className="font-medium text-brand-600 hover:text-brand-700"
          >
            Change
          </Link>
        }
      />
      {body}
    </SectionCard>
  );
}
