import type { ReactNode } from "react";
import { Badge } from "@web/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@web/components/ui/card";

/**
 * How the dashboard says a number: a count, money in dollars, a time, or a rate with its exact
 * interval. A figure held back under the floor says "too few", never 0 and never a guess
 * (OV10, TP-SMALL-CELLS), and a figure nobody has yet says so.
 */

export function TooFew() {
  return <span className="text-muted-foreground">too few</span>;
}

export function Count({
  value,
}: {
  readonly value: number | null | undefined;
}) {
  if (value === null || value === undefined) return <TooFew />;
  return (
    <span className="tabular-nums">
      {Math.round(value).toLocaleString("en-US")}
    </span>
  );
}

/** Micros of a dollar. A total with an unpriced call in it is a floor, and says "at least". */
export function Money({
  micros,
  floor = false,
}: {
  readonly micros: number | null | undefined;
  readonly floor?: boolean;
}) {
  if (micros === null || micros === undefined) return <TooFew />;
  const dollars = micros / 1_000_000;
  const shown =
    dollars !== 0 && Math.abs(dollars) < 1
      ? `$${dollars.toFixed(4)}`
      : `$${dollars.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
  return (
    <span className="tabular-nums">
      {floor ? "at least " : ""}
      {shown}
    </span>
  );
}

export function Duration({
  value,
  unit = "ms",
}: {
  readonly value: number | null | undefined;
  readonly unit?: string;
}) {
  if (value === null || value === undefined) return <TooFew />;
  if (unit === "ms" && value >= 10_000) {
    return <span className="tabular-nums">{(value / 1000).toFixed(1)} s</span>;
  }
  return (
    <span className="tabular-nums">
      {Math.round(value).toLocaleString("en-US")} {unit}
    </span>
  );
}

function percent(share: number) {
  const value = share * 100;
  return `${value >= 10 || value === 0 ? value.toFixed(0) : value.toFixed(1)}%`;
}

/** A rate as the API gives it: the share, and how far off it could be at 95%. */
export interface ShownRate {
  readonly share: number;
  readonly low: number;
  readonly high: number;
  readonly bound: "between" | "at_least" | "at_most";
  readonly n: number;
}

export function Rate({
  rate,
}: {
  readonly rate: ShownRate | null | undefined;
}) {
  if (rate === null || rate === undefined) return <TooFew />;
  let interval: string;
  if (rate.bound === "at_least") interval = `at least ${percent(rate.low)}`;
  else if (rate.bound === "at_most") interval = `at most ${percent(rate.high)}`;
  else interval = `${percent(rate.low)} to ${percent(rate.high)}`;
  return (
    <span className="tabular-nums">
      {percent(rate.share)}{" "}
      <span className="text-muted-foreground">
        ({interval}, n {rate.n.toLocaleString("en-US")})
      </span>
    </span>
  );
}

const verdictLooks = {
  certified: { variant: "success", label: "certified" },
  missed: { variant: "destructive", label: "missed" },
  // Never read as met (AGENTS.md: never mark a goal met while we are below it).
  undecided: { variant: "warning", label: "undecided" },
  not_enough: { variant: "outline", label: "not enough yet" },
  no_data: { variant: "outline", label: "no data" },
} as const;

export function Verdict({
  verdict,
}: {
  readonly verdict: keyof typeof verdictLooks;
}) {
  const look = verdictLooks[verdict];
  return <Badge variant={look.variant}>{look.label}</Badge>;
}

/** One panel: a heading people can jump to, a line on what it counts, and its figures. */
export function Panel({
  id,
  title,
  note,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="min-w-0" id={id}>
      <Card>
        <CardHeader>
          <CardTitle id={`${id}-title`}>{title}</CardTitle>
          <CardDescription>{note}</CardDescription>
        </CardHeader>
        <CardContent className="min-w-0 space-y-4">{children}</CardContent>
      </Card>
    </section>
  );
}

/** A small figure with its name, for a row of tiles. */
export function Tile({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/50 px-3 py-2">
      <dt className="type-caption text-muted-foreground">{label}</dt>
      <dd className="type-label">{children}</dd>
    </div>
  );
}
