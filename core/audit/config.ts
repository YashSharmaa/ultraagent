/**
 * What one config change means for the ledger. A path and a value are not a person's words:
 * paths are in a closed grammar the validator already held them to, and a kill or a market's
 * status gets its own row, because those are what someone looks for afterwards.
 */
import type { JsonValue } from "../control-plane/types";
import type { AuditEventInput } from "./events";
import { isAuditCode } from "./events";

function code(value: string) {
  return isAuditCode(value) ? value : "unspecified";
}

const marketPath = /^markets\.([^.]+)\./u;
const adapterKill = /^(?:markets\.[^.]+\.)?adapters\.([^.]+)\.enabled$/u;
const marketStatus = /^markets\.([^.]+)\.status$/u;

/** A value only ever reaches a row when it is a short code, and otherwise only that it moved. */
function valueCode(value: JsonValue | undefined) {
  if (value === undefined) return "unset";
  return value instanceof Object ? "structured" : code(String(value));
}

export type ConfigChangeEvent = Omit<AuditEventInput, "actor">;

/** `value` left out is an unset. */
export function configChangeEvents(input: {
  readonly path: string;
  readonly value?: JsonValue | undefined;
  readonly previous: JsonValue | undefined;
}): readonly ConfigChangeEvent[] {
  const { path, value, previous } = input;
  const market = marketPath.exec(path)?.[1];
  const moved = `${valueCode(previous)}:${valueCode(value)}`;
  const common = {
    market: market === undefined ? undefined : code(market),
    rule: code(path),
    decision: code(moved),
  };
  const events: ConfigChangeEvent[] = [
    {
      ...common,
      type:
        value === undefined ? "config.override_unset" : "config.override_set",
    },
  ];
  const killed = adapterKill.exec(path)?.[1];
  if (killed !== undefined && value === false) {
    events.push({ ...common, type: "adapter.killed", adapter: code(killed) });
  }
  if (marketStatus.test(path)) {
    events.push({ ...common, type: "market.status_changed" });
  }
  return events;
}
