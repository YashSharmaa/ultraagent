/**
 * A founder's team pass for the sign-up page (decision FI6), made by the page's own code, for
 * `e2e-portal`: the chat sends a founder this as a link to the deployment's public address, which a
 * run on this machine has none of. Run it with the server's own keys, so the server takes it.
 *
 *   tsx scripts/lib/portal-pass.ts
 *
 * It prints the pass and nothing else.
 */
// Imported here, so the keys are the ones this was started with.
const { mintTeamPass } = await import("../../agent/lib/messaging/portal.ts");
console.log(await mintTeamPass(Date.now()));
