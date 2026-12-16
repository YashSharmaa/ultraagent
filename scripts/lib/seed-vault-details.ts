/**
 * A made-up contact and address saved to one person's vault, through the vault's own service, as
 * its page saves them: for a harness that needs saved details on the real stack, such as
 * `e2e-documents`' form scenario (decision FN9). Run it with the server's own database and keys,
 * so the server can open what it seals.
 *
 *   tsx scripts/lib/seed-vault-details.ts <user id>
 *
 * Every value is made up.
 */
import { accessScopeForUser } from "../../shared/identity/access-scope.ts";

const userId = process.argv[2];
if (userId === undefined || userId.trim() === "") {
  throw new Error("Give the person's user id.");
}
const scope = accessScopeForUser(`better-auth:${userId}`);
// Imported here, so the database is the one this was started with.
const { saveVaultItem } = await import("../../db/services/vault.ts");
await saveVaultItem(scope, {
  account: "",
  kind: "contact",
  label: "Me",
  secret: JSON.stringify({
    kind: "contact",
    version: 1,
    fullName: "Asha Rao",
    email: "asha.rao@example.org",
    phone: "+12025550188",
  }),
});
await saveVaultItem(scope, {
  account: "",
  kind: "address",
  label: "Home",
  secret: JSON.stringify({
    kind: "address",
    version: 1,
    recipientName: "Asha Rao",
    line1: "12 Example Road",
    city: "Bengaluru",
    region: "Karnataka",
    postalCode: "560001",
    countryCode: "IN",
  }),
});
console.log("saved a contact and an address");
process.exit(0);
