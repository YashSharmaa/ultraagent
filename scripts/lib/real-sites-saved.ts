/**
 * `--saved-address` on the real-site lane (F03, KF4): which scenarios' person gets the made-up
 * contact and address `scripts/lib/seed-vault-details.ts` saves through the vault's own service
 * (PIN 560001, Bengaluru), as `e2e-documents` seeds its form scenario. The cot's PIN fill types a
 * PIN only where the person has exactly one saved address (`fillDeliveryPin`), and the harness
 * saved none, so KF4 could not fire live; a store's guest checkout asks for contact and address
 * details. Every value is made up, and nothing is saved without the flag.
 */

/** The scenarios a checkout reaches: the cot's cart and PIN box, and the store's guest checkout. */
export const savedAddressScenarios: ReadonlySet<string> = new Set([
  "cot3",
  "store",
]);

/** Whether this run saves the made-up details for this scenario's person. */
export function seedsSavedAddress(key: string, argv: readonly string[]) {
  return argv.includes("--saved-address") && savedAddressScenarios.has(key);
}
