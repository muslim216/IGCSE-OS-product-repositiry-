import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createInvite, listLiveInvites, type GroupDetail } from "../../api/groups";
import { Button } from "../../components/controls";
import { PageHeader, Skeleton } from "../../components/page";
import { InitialsAvatar } from "../../components/ui";
import { friendlyError } from "../../lib/errors";

/** Step 2. One link for the class chat, and the students appearing as they join. */
export default function StudentsStep({
  group,
  onNext,
}: Readonly<{ group: GroupDetail; onNext: () => void }>) {
  const queryClient = useQueryClient();
  const key = ["group-invites", group.id];
  const invites = useQuery({ queryKey: key, queryFn: () => listLiveInvites(group.id) });
  const make = useMutation({
    mutationFn: () => createInvite(group.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  // A class has at most one live link, and making one switches the last off: so
  // only when the list says there is none, and only once.
  const asked = useRef(false);
  const none = invites.isSuccess && invites.data.length === 0;
  const { mutate } = make;
  useEffect(() => {
    if (!none || asked.current) return;
    asked.current = true;
    mutate();
  }, [none, mutate]);

  const code = invites.data?.[0]?.code;
  const link = code ? `${window.location.origin}/join/${code}` : null;
  const failed = invites.error ?? make.error;
  // A phone's own share sheet, which is where WhatsApp is.
  const canShare = typeof navigator.share === "function";
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Add your students"
        description="Send this link to your class group chat. Students open it on their phone and join in a minute."
      />
      <div>
        <p className="text-sm font-medium text-ink-900">Join link for {group.name}</p>
        {link && (
          <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-muted px-3 py-2">
            <code className="min-w-0 flex-1 basis-56 break-all text-sm text-ink-900">{link}</code>
            {canShare && (
              <Button
                size="sm"
                onClick={() =>
                  // Closing the phone's own sheet rejects; that is not a failure.
                  void navigator
                    .share({ text: `Join ${group.name} on Avora: ${link}` })
                    .catch(() => undefined)
                }
              >
                Share
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                // Inside a promise, so a browser with no clipboard says "no"
                // rather than throwing before anything can catch it.
                Promise.resolve()
                  .then(() => navigator.clipboard.writeText(link))
                  .then(
                    () => setCopied("yes"),
                    () => setCopied("no"),
                  )
              }
            >
              {copied === "yes" ? "Copied" : "Copy link"}
            </Button>
          </div>
        )}
        {!link && failed && (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            <p role="alert" className="text-risk-600">
              {friendlyError(failed, "The link didn't load.")}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => (invites.isError ? invites.refetch() : make.mutate())}
            >
              Try again
            </Button>
          </div>
        )}
        {!link && !failed && <Skeleton className="mt-2 h-11 w-full" />}
        <output className="mt-2 block text-sm text-ink-500">
          {copied === "no"
            ? "Copying didn't work here. Select the link and copy it yourself."
            : "It works for 14 days. Parents get their own link once their child has joined."}
        </output>
      </div>

      <section aria-labelledby="joined">
        <h2 id="joined" className="text-sm font-medium text-ink-900">
          Joined so far{group.members.length > 0 && ` (${group.members.length})`}
        </h2>
        {group.members.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-line-control px-4 py-5 text-sm text-ink-500">
            Nobody yet. They appear here as they join.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-surface">
            {group.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <InitialsAvatar name={m.name} size="sm" />
                <span className="font-medium text-ink-900">{m.name}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-sm text-ink-500">
          No need to wait for everyone. Late joiners still see the homework.
        </p>
      </section>

      <div className="flex justify-end border-t border-line pt-5">
        <Button size="lg" onClick={onNext}>
          Continue
        </Button>
      </div>
    </div>
  );
}
