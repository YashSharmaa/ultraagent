/**
 * What a button under the money desk's messages carries (decision MO8): `mo:` then `i` for a money
 * row or `v` for an invoice, its id as 32 hex digits, and one letter for what the tap does. A tap
 * is the person's yes to exactly what its button shows; the row and its owner are read again from
 * the database before anything happens, so a key alone can do nothing. 38 bytes, inside Telegram's
 * 64 with the adapter's own mark. Pure.
 */
const actions = {
  p: "pay",
  d: "paid",
  x: "not_mine",
  c: "cancel",
  s: "stop",
  h: "chase",
  n: "send",
  b: "send_bare",
  l: "later",
} as const;

export type MoneyTap = (typeof actions)[keyof typeof actions];

const letters: Readonly<Record<MoneyTap, string>> = {
  pay: "p",
  paid: "d",
  not_mine: "x",
  cancel: "c",
  stop: "s",
  chase: "h",
  send: "n",
  /** [Send] under a chaser that named no file: it goes with none, whatever turns up later (R3CY6). */
  send_bare: "b",
  later: "l",
};

/** The action a key's letter names, or undefined for a letter that names none. */
function actionOf(letter: string): MoneyTap | undefined {
  return Object.entries(actions).find(([key]) => key === letter)?.[1];
}

/** The key for a tap on a row (`item`) or an invoice (`invoice`). */
export function moneyKey(of: "item" | "invoice", id: string, tap: MoneyTap) {
  return `mo:${of === "item" ? "i" : "v"}${id.replaceAll("-", "").toLowerCase()}:${letters[tap]}`;
}

/** A tap's target and action, or undefined for a key that is not the money desk's. */
export function readMoneyKey(value: string) {
  const match = /^mo:([iv])([0-9a-f]{32}):([pdxcshnbl])$/u.exec(value);
  if (!match) return undefined;
  const hex = match[2] ?? "";
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const action = actionOf(match[3] ?? "");
  if (action === undefined) return undefined;
  return {
    of: match[1] === "i" ? ("item" as const) : ("invoice" as const),
    id,
    action,
  };
}
