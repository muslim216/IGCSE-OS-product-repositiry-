import { Button } from "../../components/controls";

/** One section of the page that didn't load, with its own way to try again. */
export default function LoadFailed({
  message,
  retrying,
  onRetry,
}: Readonly<{ message: string; retrying: boolean; onRetry: () => void }>) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-risk-600">
        {message}
      </p>
      <Button variant="secondary" size="sm" loading={retrying} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
