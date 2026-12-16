import type { ReactNode } from "react";
import { Badge } from "@web/components/ui/badge";
import { TableCell, TableRow } from "@web/components/ui/table";

/** No space, so no sentence fits. `__none__` and a `regime/obligation` key are codes here too. */
const shownCodePattern = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}$/u;

/**
 * A column that should only ever hold a code. The ones the database does not hold to that are
 * shown through this, so a row that somehow holds a sentence cannot put it on this screen.
 */
export function ShownCode({
  value,
}: {
  readonly value: string | null | undefined;
}) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-muted-foreground">-</span>;
  }
  return shownCodePattern.test(value) ? (
    <span className="type-compact-code">{value}</span>
  ) : (
    <span className="text-muted-foreground">(not a code, so not shown)</span>
  );
}

export function Instant({ at }: { readonly at: Date | number }) {
  const date = new Date(at);
  return (
    <time className="whitespace-nowrap" dateTime={date.toISOString()}>
      {date.toISOString().slice(0, 19).replace("T", " ")} UTC
    </time>
  );
}

const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;

/** How long until then, or how long since, in the largest unit that is any use. */
export function timeLeft(at: number, now: number) {
  const gap = Math.abs(at - now);
  const amount =
    gap >= 2 * dayMs
      ? `${String(Math.floor(gap / dayMs))} days`
      : `${String(Math.max(1, Math.round(gap / hourMs)))} hours`;
  return at >= now ? `${amount} left` : `${amount} over`;
}

export function NothingHere({
  columns,
  children,
}: {
  readonly columns: number;
  readonly children: ReactNode;
}) {
  return (
    <TableRow>
      <TableCell colSpan={columns} variant="empty">
        {children}
      </TableCell>
    </TableRow>
  );
}

const statusVariants = {
  live: "success",
  beta: "information",
  internal: "information",
  waitlist: "secondary",
  off: "outline",
  hold: "warning",
  deny: "destructive",
} as const;

export function StatusBadge({
  status,
}: {
  readonly status: keyof typeof statusVariants;
}) {
  return <Badge variant={statusVariants[status]}>{status}</Badge>;
}
