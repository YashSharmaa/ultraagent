import { Alert, AlertDescription, AlertTitle } from "@web/components/ui/alert";
import type { readRunningPlane } from "@app/_lib/running-plane";

/** What is on the page may not be the whole story, and an operator should hear it first. */
export function PlaneWarnings({
  world,
}: {
  readonly world: Pick<
    Awaited<ReturnType<typeof readRunningPlane>>,
    "rejected" | "unreadable"
  >;
}) {
  const refused = world.rejected.flatMap((layer) => layer.issues);
  if (!world.unreadable && refused.length === 0) return null;
  return (
    <Alert variant="warning">
      <AlertTitle>
        Some of the plane&apos;s overrides could not be applied
      </AlertTitle>
      <AlertDescription>
        <ul>
          {refused.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
        <p>What is below leaves them out. See pnpm ctl doctor.</p>
      </AlertDescription>
    </Alert>
  );
}
