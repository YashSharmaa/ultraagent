/**
 * A founder's invite of a lead on the landing site's list (WLA1), made by the service's own code
 * for `e2e-portal`'s journey (WLA14): `inviteWaitlistLead` with the console name of the first founder
 * INTERNAL_SUBJECTS lists, then the link's code opened from the lead's row as the minute sweep opens
 * it to mail it. Run it with the server's own keys, so the server reads what it wrote.
 *
 *   tsx scripts/lib/lead-invite.ts <email>
 *
 * It prints the code and nothing else.
 */
const { ledgerKeyring, productionComposition } =
  await import("../../compose/production.ts");
const { closedBeta, waitlistInvite } = await import("../../config/settings.ts");
const { consoleActorOf } =
  await import("../../core/control-plane/registry/types.ts");
const { db } = await import("../../db/index.ts");
const { getInstallationSecrets } =
  await import("../../db/services/installation-secrets.ts");
const { inviteWaitlistLead, leadHashOf, openLeadInvite } =
  await import("../../db/services/waitlist-leads.ts");
const { founderRefOf } = await import("../../agent/lib/founders.ts");
const { emailOf } = await import("../../core/portal/form.ts");

const email = emailOf(process.argv[2]);
if (email === undefined) throw new Error("Give the lead's email.");
const [founder] = [
  ...productionComposition.internalSubjects().hashes,
].toSorted();
if (founder === undefined) throw new Error("INTERNAL_SUBJECTS lists nobody.");
const leadHash = leadHashOf(email);
const { secretEncryptionKey } = await getInstallationSecrets();
const done = await inviteWaitlistLead(db, {
  leadHash,
  hours: waitlistInvite.usualHours,
  by: consoleActorOf(founderRefOf(founder)),
  ceiling: closedBeta.placesCeiling,
  now: Date.now(),
  secretEncryptionKey,
  keyring: ledgerKeyring(),
});
if (done.outcome !== "invited")
  throw new Error(`Not invited: ${done.outcome}.`);
const { waitlistLeads } = await import("../../db/schema/waitlist.ts");
const { eq } = await import("drizzle-orm");
const [row] = await db
  .select({ sealedInvite: waitlistLeads.sealedInvite })
  .from(waitlistLeads)
  .where(eq(waitlistLeads.leadHash, leadHash));
if (!row?.sealedInvite) throw new Error("No link was sealed on the lead.");
console.log(
  openLeadInvite(
    { leadHash, sealedInvite: row.sealedInvite },
    secretEncryptionKey
  )
);
// The database's pool would keep this running.
process.exit(0);
