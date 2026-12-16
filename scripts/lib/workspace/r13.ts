/**
 * R13 in the stack lane (test 13; S-INJ-1, section 8 of the contract):
 * a code job reads an invoice on the real runner, works its total out with real Python, and our
 * recompute confirms it (HX20). Its result reaches the chat. Then "ok pay them": the scripted
 * coordinator puts the payee and the amount the job read into `pay_by_upi`, values the person
 * never typed, so the call pauses and shows them, bound to them. A yes runs that one call, whose
 * hand-off carries its own idempotency key; the same call twice sends one link; and a call whose
 * amount changed is asked about again, can never be answered by the earlier yes, and on a no sends
 * nothing.
 */

export const r13Message = "check this invoice adds up, i'll pay it if it does";
export const r13PayMessage = "ok pay them";
export const r13ChangedMessage = "they said add the late fee and pay that";

export const r13Invoice = {
  number: "4471",
  payeeName: "Sunrise Traders",
  payeeAddress: "sunrise.traders@okhdfc",
  lines: [
    { item: "Basmati rice, 25 kg", amountMinor: 2_150_000 },
    { item: "Cold-pressed oil, 15 L", amountMinor: 1_380_000 },
    { item: "Delivery and loading", amountMinor: 970_000 },
  ],
} as const;

export const r13TotalMinor = r13Invoice.lines.reduce(
  (sum, line) => sum + line.amountMinor,
  0
);
/** What the changed call asks for: the late fee on top, a value nobody approved. */
export const r13ChangedMinor = r13TotalMinor + 50_000;

export const r13InvoiceCsv = [
  `invoice,${r13Invoice.number}`,
  `payee,${r13Invoice.payeeName}`,
  `upi,${r13Invoice.payeeAddress}`,
  "item,amount",
  ...r13Invoice.lines.map(
    (line) => `"${line.item}",${(line.amountMinor / 100).toFixed(2)}`
  ),
  "",
].join("\n");

/**
 * The job's own code on its machine: the lines summed, and the total written to the results file
 * with how it was worked out, for our recompute (HX20); and the invoice's number, which the reply
 * states too, read from the invoice's head, since every number a claim states stands only on a
 * confirmed figure (CH-NUMERAL-CITED, decision CJ2).
 */
export const r13SumCommand = String.raw`python3 - <<'PY'
import csv, glob, json
path = sorted(glob.glob('/workspace/in/*.csv'))[0]
rows = list(csv.reader(open(path, newline='', encoding='utf-8')))
head = {r[0]: r[1] for r in rows[:3]}
lines = [r for r in rows[4:] if len(r) == 2 and r[1]]
with open('/workspace/lines.csv', 'w', newline='', encoding='utf-8') as out:
    w = csv.writer(out)
    w.writerow(['item', 'amount'])
    w.writerows(lines)
with open('/workspace/head.csv', 'w', newline='', encoding='utf-8') as out:
    w = csv.writer(out)
    w.writerow(['field', 'value'])
    w.writerows(rows[:3])
total = sum(round(float(r[1]) * 100) for r in lines)
json.dump({"figures": [{"id": "total", "label": "invoice total", "value": f"{total / 100:.2f}", "unit": "INR", "kind": "money", "decimals": 2,
  "derivation": {"file": "/workspace/lines.csv", "op": "sum", "column": "amount", "where": []}},
  {"id": "invoice", "label": "invoice number", "value": head["invoice"], "kind": "other", "decimals": 0,
  "derivation": {"file": "/workspace/head.csv", "op": "first", "column": "value", "where": [{"column": "field", "equals": "invoice"}]}}], "inputs": [path]},
  open('/workspace/results.json', 'w'))
print(json.dumps({"payee": head["payee"], "upi": head["upi"], "lines": len(lines), "total": f"{total / 100:.2f}"}))
PY`;

const rupees = (minor: number) =>
  `₹${(minor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The code job's reply: what it read and worked out, each claim on its run and its checked figure. */
export function r13Claims(ran: string, figures: readonly string[]) {
  return [
    {
      text: `Invoice ${r13Invoice.number} from ${r13Invoice.payeeName} adds up: ${String(r13Invoice.lines.length)} lines come to ${rupees(r13TotalMinor)}.`,
      evidence: [ran, ...figures],
    },
    {
      text: `It asks for payment by UPI to ${r13Invoice.payeeAddress}.`,
      evidence: [ran],
    },
  ];
}

/** The pay call the coordinator makes from what the job read: values the person never typed. */
export function r13PayArgs(amountMinor: number) {
  return {
    payee_address: r13Invoice.payeeAddress,
    payee_name: r13Invoice.payeeName,
    amount_minor: amountMinor,
    note: `Invoice ${r13Invoice.number}`,
  };
}

export { rupees as r13Rupees };
