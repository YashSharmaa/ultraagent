import Link from "next/link";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Label } from "@web/components/ui/label";
import { cn } from "@web/components/class-names";

export function Filters({
  fields,
  kept,
}: {
  readonly fields: readonly {
    readonly name: string;
    readonly label: string;
    readonly value: string | undefined;
    readonly hint?: string;
    readonly options?: readonly string[];
  }[];
  /** What the page's other choices have settled, so filtering does not lose them. */
  readonly kept?: Readonly<Record<string, string>>;
}) {
  return (
    <form className="flex flex-wrap items-end gap-3" method="get">
      {Object.entries(kept ?? {}).map(([name, value]) => (
        <input key={name} name={name} type="hidden" value={value} />
      ))}
      {fields.map(({ name, label, value, hint, options }) => (
        <div className="w-44 space-y-1" key={name}>
          {/* Ahead of the rest, so the space below a field stays the same with one or not. */}
          {options ? (
            <datalist id={`filter-${name}-options`}>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </datalist>
          ) : null}
          <Label htmlFor={`filter-${name}`}>{label}</Label>
          <Input
            defaultValue={value}
            id={`filter-${name}`}
            list={options ? `filter-${name}-options` : undefined}
            name={name}
            placeholder={hint}
          />
        </div>
      ))}
      <Button type="submit" variant="outline">
        Show
      </Button>
    </form>
  );
}

/** A choice between a few views of the same page. Each is a link, so the address says which. */
export function Choices({
  label,
  options,
}: {
  readonly label: string;
  readonly options: readonly {
    readonly label: string;
    readonly href: string;
    readonly current: boolean;
  }[];
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-1">
      <span className="mr-1 type-label text-muted-foreground">{label}</span>
      {options.map((option) => (
        <Link
          aria-current={option.current ? "true" : undefined}
          className={cn(
            "rounded-lg px-2 py-0.5 type-label outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
            option.current ? "bg-muted" : "text-muted-foreground"
          )}
          href={option.href}
          key={option.label}
          prefetch={false}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
