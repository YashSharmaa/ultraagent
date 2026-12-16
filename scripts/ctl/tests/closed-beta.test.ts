/**
 * `pnpm ctl beta waitlist` and `beta accept`, end to end on real SQL (FD2; decisions CBT7, CBT10,
 * CBT12, CBT20): the founders pick an entry, its place is bound to its number and counted against
 * the cap, and the accept sends nothing: it prints the email's words and any address the entry
 * kept, marked not proven to be the number's, and that address is deleted in the accept's own
 * transaction. No full number is printed but by `--reveal`, on the ledger. A mail vendor's wire is
 * faked, keys and terms included, to show nothing reaches it. Made-up people.
 */
import { execFileSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { complianceSignoffs } from "@db/schema/compliance";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import {
  waitlistBlockedDomains,
  waitlistEntries,
  waitlistLeads,
} from "@db/schema/waitlist";
import { readAuditKeyring } from "@db/services/audit/keys";
import { signedSignoffRow } from "@db/services/compliance";
import {
  joinWaitlist,
  leaveWaitlist,
  listWaitlist,
} from "@db/services/waitlist";
import { joinWaitlistLead, leadHashOf } from "@db/services/waitlist-leads";
import { subjectHash } from "@shared/identity/subject-hash";
import { countryTable } from "@config/regimes";
import { closedBeta, googleTesting, landingSite } from "@config/settings";
import { acceptanceEmail } from "@core/beta/acceptance";
import { maskedNumber } from "@core/portal/number";
import { appsOpenIn } from "@core/portal/routing";
import { everySignoff } from "@tests/helpers/compliance";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-24T12:00:00Z");
const secret = Buffer.alloc(32, 9).toString("base64");
const number = "+61412345678";
const numberHash = subjectHash("waitlist", number);
const ref = `w-${numberHash.slice(0, 8)}`;
const email = "tester@example.com";

const ledgerKeys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
  ["SECRET_ENCRYPTION_KEY", secret],
]);
const appOrigin = "https://app.example.com";
const mailKeys = new Map([
  ["RESEND_API_KEY", `re_test_${"x".repeat(24)}`],
  [
    "RESEND_WEBHOOK_SECRET",
    `whsec_${Buffer.from("fake-signing-key").toString("base64")}`,
  ],
  ["AGENT_MAIL_DOMAIN", "in.agent.example"],
  // This deployment's own public address, where the acceptance email's link goes.
  ["BETTER_AUTH_URL", appOrigin],
]);
// Testers come in where the founders stand, at internal (the founders' answer (a), CBT1).
const atInternal = JSON.stringify({ "markets.au.status": "internal" });
const atBeta = JSON.stringify({ "markets.au.status": "beta" });

/**
 * The registry as it would be once a founder has read the mail vendor's terms and recorded that it
 * does not train on mail, so a mail port could serve: the accept still sends nothing (CBT20).
 */
function withTermsRead(definition: (typeof adapterRegistry)[number]) {
  return {
    ...definition,
    handling: {
      ...definition.handling,
      training: {
        usesContentByDefault: false,
        disabledBy: "not-applicable" as const,
      },
    },
  };
}
const termsRead = adapterRegistry.map((definition) =>
  definition.handling.adapterId === "resend"
    ? withTermsRead(definition)
    : definition
);

/** Whatever reached the network, the command's own way to it or the process's: nothing should. */
let sent: { url: string; body: string }[] = [];
const fakeResend: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  sent.push({ url, body: z.string().catch("").parse(init?.body) });
  return Promise.resolve(
    new Response(JSON.stringify({ id: "re_sent_1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  const { keyring } = readAuditKeyring((name) => ledgerKeys.get(name), true);
  if (!keyring) throw new Error("No keyring from those keys.");
  await database.insert(complianceSignoffs).values(
    everySignoff.map((signoff) =>
      signedSignoffRow(keyring, {
        obligation: signoff.obligation,
        signedBy: signoff.by,
        evidence: signoff.evidence,
        expiresOn: signoff.expiresOn,
        recordedBy: "test-operator",
      })
    )
  );
});

beforeEach(async () => {
  sent = [];
  vi.stubGlobal("fetch", fakeResend);
  await database.delete(betaInvites);
  await database.delete(waitlistEntries);
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await client.close();
});

async function joined(withEmail: boolean | string) {
  await joinWaitlist(database, {
    numberHash,
    number,
    country: "AU",
    market: "au",
    consentWording: "c".repeat(16),
    now,
    secretEncryptionKey: secret,
    keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    email: withEmail === true ? email : withEmail || undefined,
  });
}

async function run(
  args: readonly string[],
  options: {
    readonly overrides?: string;
    readonly print?: (line: string) => void;
    readonly fetch?: typeof fetch;
    /** Names left out of the environment, as on a host that never set them. */
    readonly unset?: readonly string[];
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const env = new Map([...ledgerKeys, ...mailKeys]);
  if (options.overrides) env.set("CONTROL_PLANE_OVERRIDES", options.overrides);
  for (const name of options.unset ?? []) env.delete(name);
  const code = await runCtl(args, {
    file: controlPlane,
    registry: termsRead,
    readEnv: (name) => env.get(name),
    production: true,
    actor: "test-operator",
    database,
    print: (line) => {
      options.print?.(line);
      out.push(line);
    },
    printError: (line) => err.push(line),
    now: () => now,
    fetch: options.fetch ?? fakeResend,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const types = async () =>
  (await database.select().from(auditEvents)).map((row) => ({
    type: row.type,
    reason: row.reasonCode,
  }));

describe("pnpm ctl beta waitlist", () => {
  it("lists each entry by reference and a masked number, never the number", async () => {
    await joined(true);
    const listed = await run(["beta", "waitlist"], { overrides: atInternal });
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(ref);
    expect(listed.out).toContain("+61 4•• ••• 678");
    expect(listed.out).toContain("email: yes");
    expect(listed.out).toContain("waiting");
    expect(listed.out).not.toContain("412345678");
    expect(listed.out).not.toContain(email);
  });

  it("shows one entry's number with --reveal, on the ledger first, and asks why", async () => {
    await joined(true);
    expect((await run(["beta", "waitlist", "--reveal", ref])).code).toBe(2);
    const shown = await run([
      "beta",
      "waitlist",
      "--reveal",
      ref,
      "--reason",
      "Reach out",
    ]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(number);
    // The address is shown once, by the accept that gives the place, so the reveal names only
    // that one is kept (CBT20).
    expect(shown.out).not.toContain(email);
    expect(shown.out).toContain(
      "email: kept, shown once by pnpm ctl beta accept"
    );
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(true);
    expect(await types()).toContainEqual({
      type: "waitlist.entry_revealed",
      reason: "founder_outreach",
    });
  });
});

/** A lead's reference as `beta waitlist` shows it. */
const leadRefOf = (address: string) => `l-${leadHashOf(address).slice(0, 8)}`;

describe("pnpm ctl beta waitlist and the landing site's list (JWL12)", () => {
  const leadEmail = "lead.person@example.com";
  const leadName = "Rowan Vale";

  beforeEach(async () => {
    await database.delete(waitlistLeads);
    await database.delete(waitlistBlockedDomains);
    await joinWaitlistLead(database, {
      email: leadEmail,
      name: leadName,
      consentWording: "d".repeat(16),
      welcome: false,
      now,
      secretEncryptionKey: secret,
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    });
  });

  const leadEvents = async () =>
    (await database.select().from(auditEvents))
      .filter((row) => row.channel === "waitlist_site")
      .map((row) => ({ type: row.type, reason: row.reasonCode }));

  it("lists each lead by reference, a masked email and its days, never the name", async () => {
    const listed = await run(["beta", "waitlist"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(
      `${leadRefOf(leadEmail)} l•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: not sent`
    );
    expect(listed.out).not.toContain(leadEmail);
    expect(listed.out).not.toContain("Rowan");
    const json = await run(["beta", "waitlist", "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({
      entries: [],
      leads: [
        {
          ref: leadRefOf(leadEmail),
          email: "l•••@example.com",
          joined: "2026-11-24",
          expires: "2027-11-24",
          welcome: "none",
          invite: "none",
        },
      ],
    });
    expect(json.out).not.toContain("Rowan");
    // A listing of one market leaves the list with no market out.
    const one = await run(["beta", "waitlist", "--market", "au"]);
    expect(one.out).not.toContain(leadRefOf(leadEmail));
  });

  it("shows whether each lead's welcome note went, on its day, is due, or never was (WLM6)", async () => {
    const keyring = readAuditKeyring(
      (name) => ledgerKeys.get(name),
      true
    ).keyring;
    for (const address of [
      "due.person@example.com",
      "sent.person@example.com",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One join after another.
      await joinWaitlistLead(database, {
        email: address,
        name: "Jordan Lake",
        consentWording: "e".repeat(16),
        welcome: true,
        now,
        secretEncryptionKey: secret,
        keyring,
      });
    }
    await database
      .update(waitlistLeads)
      .set({ welcomedAt: new Date(now + 60_000), welcomeDueAt: null })
      .where(eq(waitlistLeads.leadHash, leadHashOf("sent.person@example.com")));
    const listed = await run(["beta", "waitlist"]);
    expect(listed.out).toContain(
      `${leadRefOf("due.person@example.com")} d•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: due`
    );
    expect(listed.out).toContain(
      `${leadRefOf("sent.person@example.com")} s•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: sent 2026-11-24`
    );
    expect(listed.out).toContain(
      `${leadRefOf(leadEmail)} l•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: not sent`
    );
    expect(listed.out).not.toContain("Jordan");
  });

  it("shows each lead's invite beside its welcome note in words: sent and open until, sending, failed, ran out, in since, place taken back or not sent (WLM33, WLA13)", async () => {
    const keyring = readAuditKeyring(
      (name) => ledgerKeys.get(name),
      true
    ).keyring;
    const people = [
      "invited.person@example.com",
      "sending.person@example.com",
      "failed.person@example.com",
      "lapsed.person@example.com",
      "placed.person@example.com",
      "revoked.person@example.com",
    ];
    for (const address of people) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One join after another.
      await joinWaitlistLead(database, {
        email: address,
        name: "Jordan Lake",
        consentWording: "e".repeat(16),
        welcome: false,
        now,
        secretEncryptionKey: secret,
        keyring,
      });
    }
    const set = (
      address: string,
      values: Partial<typeof waitlistLeads.$inferInsert>
    ) =>
      database
        .update(waitlistLeads)
        .set(values)
        .where(eq(waitlistLeads.leadHash, leadHashOf(address)));
    const week = new Date(now + 7 * 24 * 60 * 60 * 1000);
    const open = (index: number) => ({
      inviteLinkHash: String(index).repeat(64),
      inviteExpiresAt: week,
    });
    await set("invited.person@example.com", {
      ...open(1),
      invitedAt: new Date(now + 60_000),
    });
    await set("sending.person@example.com", {
      ...open(2),
      inviteDueAt: new Date(now),
      sealedInvite: "sealed",
    });
    await set("failed.person@example.com", {
      ...open(3),
      inviteTries: 3,
      sealedInvite: "sealed",
    });
    await set("lapsed.person@example.com", {
      inviteExpiresAt: new Date(now - 1000),
      invitedAt: new Date(now - 60_000),
    });
    const places = await database
      .insert(betaInvites)
      .values(
        [4, 5].map((index) => ({
          market: "au",
          codeHash: String(index).repeat(64),
          issuedBy: "lead:0123456789abcdef",
          issuedAt: new Date(now),
          expiresAt: week,
          acceptedAt: index === 4 ? new Date(now) : null,
          revokedAt: index === 5 ? new Date(now) : null,
        }))
      )
      .returning({ id: betaInvites.id });
    await set("placed.person@example.com", {
      inviteId: places[0]?.id,
      inviteExpiresAt: week,
    });
    await set("revoked.person@example.com", {
      inviteId: places[1]?.id,
      inviteExpiresAt: week,
    });
    const listed = await run(["beta", "waitlist"]);
    for (const [address, invite] of [
      ["invited.person@example.com", "sent 2026-11-24 open until 2026-12-01"],
      ["sending.person@example.com", "sending"],
      ["failed.person@example.com", "failed"],
      ["lapsed.person@example.com", "ran out"],
      ["placed.person@example.com", "in since 2026-11-24"],
      ["revoked.person@example.com", "place taken back"],
      [leadEmail, "not sent"],
    ] as const) {
      expect(listed.out).toContain(
        `${leadRefOf(address)} ${address.slice(0, 1)}•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: not sent, invite: ${invite}`
      );
    }
    const json = await run(["beta", "waitlist", "--json"]);
    const leads = z
      .object({
        leads: z.array(
          z.object({
            ref: z.string(),
            invite: z.string(),
            openUntil: z.string().nullable(),
          })
        ),
      })
      .parse(JSON.parse(json.out)).leads;
    expect(
      Object.fromEntries(leads.map((lead) => [lead.ref, lead.invite]))
    ).toMatchObject({
      [leadRefOf("invited.person@example.com")]: "sent",
      [leadRefOf("sending.person@example.com")]: "sending",
      [leadRefOf("failed.person@example.com")]: "failed",
      [leadRefOf("lapsed.person@example.com")]: "lapsed",
      [leadRefOf("placed.person@example.com")]: "placed",
      [leadRefOf("revoked.person@example.com")]: "lapsed",
      [leadRefOf(leadEmail)]: "none",
    });
    expect(
      leads.find((lead) => lead.ref === leadRefOf("invited.person@example.com"))
        ?.openUntil
    ).toBe("2026-12-01");
    expect(listed.out + json.out).not.toContain("Jordan");
    expect(listed.out + json.out).not.toContain("1111111111");
    await database.delete(betaInvites);
  });

  it("invites a lead with --invite and a reason: its own link, 168 hours unless --hours says, on the ledger as the command's actor (WLA13)", async () => {
    expect(
      (await run(["beta", "waitlist", "--invite", leadRefOf(leadEmail)])).code
    ).toBe(2);
    const invited = await run([
      "beta",
      "waitlist",
      "--invite",
      leadRefOf(leadEmail),
      "--reason",
      "A place is ready",
    ]);
    expect(invited.code).toBe(0);
    expect(invited.out).toContain(
      "is invited: a single-use link of their own, open until 2026-12-01T12:00 UTC"
    );
    const [row] = await database
      .select()
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, leadHashOf(leadEmail)));
    expect(row?.invitedBy).toBe("test-operator");
    expect(row?.inviteLinkHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(row?.inviteDueAt?.getTime()).toBe(now);
    expect(await database.select().from(betaInvites)).toEqual([]);
    expect(await leadEvents()).toContainEqual({
      type: "beta.lead_invited",
      reason: "hours_168",
    });
    const again = await run([
      "beta",
      "waitlist",
      "--invite",
      leadRefOf(leadEmail),
      "--reason",
      "Again",
    ]);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("already on its way");
    const outOfRange = await run([
      "beta",
      "waitlist",
      "--invite",
      leadRefOf(leadEmail),
      "--hours",
      "169",
      "--reason",
      "Too long",
    ]);
    expect(outOfRange.code).not.toBe(0);
    expect(outOfRange.err).toContain("from 1 to 168");
  });

  it("blocks and unblocks a lead, and a domain with the leads under it, on the ledger by the domain's hash alone (WLA13)", async () => {
    await joinWaitlistLead(database, {
      email: "someone@mail.corp.example",
      name: "Jordan Lake",
      consentWording: "e".repeat(16),
      welcome: false,
      now,
      secretEncryptionKey: secret,
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    });
    const corp = leadRefOf("someone@mail.corp.example");
    await run(["beta", "waitlist", "--invite", corp, "--reason", "Ready"]);
    expect(
      (await run(["beta", "waitlist", "--block", leadRefOf(leadEmail)])).code
    ).toBe(2);
    const blocked = await run([
      "beta",
      "waitlist",
      "--block",
      leadRefOf(leadEmail),
      "--reason",
      "Asked us not to",
    ]);
    expect(blocked.code).toBe(0);
    const domain = await run([
      "beta",
      "waitlist",
      "--block-domain",
      "corp.example",
      "--reason",
      "A competitor",
    ]);
    expect(domain.code).toBe(0);
    expect(domain.out).toContain(
      "1 lead' open link or unspent place taken back"
    );
    const personal = await run([
      "beta",
      "waitlist",
      "--block-domain",
      "gmail.com",
      "--reason",
      "No",
    ]);
    expect(personal.code).not.toBe(0);
    expect(personal.err).toContain("personal-mail domain");
    const listed = await run(["beta", "waitlist"]);
    expect(listed.out).toContain(
      `${leadRefOf(leadEmail)} l•••@example.com joined 2026-11-24, expires 2027-11-24, welcome: not sent, invite: not sent, blocked (this lead)`
    );
    expect(listed.out).toContain(`${corp} s•••@mail.corp.example`);
    expect(listed.out).toContain("link taken back, blocked (its domain)");
    expect(listed.out).toContain("Blocked email domains: corp.example");
    const json = z
      .object({ blockedDomains: z.array(z.string()) })
      .parse(JSON.parse((await run(["beta", "waitlist", "--json"])).out));
    expect(json.blockedDomains).toEqual(["corp.example"]);
    const invite = await run([
      "beta",
      "waitlist",
      "--invite",
      corp,
      "--reason",
      "Ready",
    ]);
    expect(invite.code).not.toBe(0);
    expect(invite.err).toContain("blocked");
    expect(
      (
        await run([
          "beta",
          "waitlist",
          "--unblock-domain",
          "corp.example",
          "--reason",
          "Not one",
        ])
      ).code
    ).toBe(0);
    expect(
      (
        await run([
          "beta",
          "waitlist",
          "--unblock",
          leadRefOf(leadEmail),
          "--reason",
          "Mistake",
        ])
      ).code
    ).toBe(0);
    const events = await types();
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "waitlist.lead_blocked",
        "waitlist.lead_unblocked",
        "waitlist.domain_blocked",
        "waitlist.domain_unblocked",
      ])
    );
    const rows = await database.select().from(auditEvents);
    expect(JSON.stringify(rows)).not.toContain("corp.example");
    expect(
      (
        await run([
          "beta",
          "waitlist",
          "--block",
          "l-ffff",
          "--unblock",
          "l-ffff",
          "--reason",
          "x",
        ])
      ).code
    ).toBe(2);
  });

  // After a rotation a lead sealed under the old key no longer opens; the list still shows (R5).
  it("lists a lead its key no longer opens as masked, and the rest as before", async () => {
    await joinWaitlistLead(database, {
      email: "rotated.person@example.com",
      name: "Sage Holloway",
      consentWording: "d".repeat(16),
      welcome: false,
      now,
      secretEncryptionKey: Buffer.alloc(32, 4).toString("base64"),
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    });
    const listed = await run(["beta", "waitlist"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(
      `${leadRefOf("rotated.person@example.com")} ••• joined 2026-11-24`
    );
    expect(listed.out).toContain(`${leadRefOf(leadEmail)} l•••@example.com`);
  });

  it("shows one lead's name and email with --reveal, on the ledger first, and asks why", async () => {
    const before = (await leadEvents()).length;
    expect(
      (await run(["beta", "waitlist", "--reveal", leadRefOf(leadEmail)])).code
    ).toBe(2);
    expect(await leadEvents()).toHaveLength(before);
    const shown = await run([
      "beta",
      "waitlist",
      "--reveal",
      leadRefOf(leadEmail),
      "--reason",
      "Write about a place",
    ]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(`${leadName} <${leadEmail}>`);
    expect((await leadEvents()).slice(before)).toEqual([
      { type: "waitlist.entry_revealed", reason: "founder_outreach" },
    ]);
  });

  it("takes one lead off with --remove and a reason, on the ledger, and refuses one it cannot find", async () => {
    expect(
      (await run(["beta", "waitlist", "--remove", leadRefOf(leadEmail)])).code
    ).toBe(2);
    expect(await database.select().from(waitlistLeads)).toHaveLength(1);
    const removed = await run([
      "beta",
      "waitlist",
      "--remove",
      leadRefOf(leadEmail),
      "--reason",
      "Asked by mail",
    ]);
    expect(removed.code).toBe(0);
    expect(await database.select().from(waitlistLeads)).toEqual([]);
    expect(await leadEvents()).toContainEqual({
      type: "consent.revoked",
      reason: "lead_removed",
    });
    const again = await run([
      "beta",
      "waitlist",
      "--remove",
      leadRefOf(leadEmail),
      "--reason",
      "Asked by mail",
    ]);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("No lead is");
  });
});

/** The mark every shown address carries: nothing on the waitlist proves whose it is (CBT20). */
const unproven = "(not proven to be theirs)";

describe("pnpm ctl beta accept", () => {
  it("gives the place by reference, shows the address by its first letter and domain alone, marked unproven, sends nothing, and deletes it (CBT20, OBR6)", async () => {
    await joined(true);
    const accepted = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    expect(accepted.err).toBe("");
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain("+61 4•• ••• 678");
    expect(accepted.out).not.toContain("412345678");
    // A mail port could serve here, keys and terms on record, and still nothing went.
    expect(sent).toEqual([]);
    // Never in the clear (OBR6): a terminal's output can be kept.
    expect(accepted.out).not.toContain(email);
    expect(accepted.out).toContain("left: t•••@example.com");
    expect(accepted.out).toContain(unproven);
    expect(accepted.out).toContain("You're in");
    // The link is this deployment's own address, never a fixed one.
    expect(accepted.out).toContain(`${appOrigin}/`);
    expect(accepted.out).not.toContain("ultraagenthq.com");
    expect(accepted.out).toContain("Nothing was sent");
    const [row] = await database.select().from(betaInvites);
    expect(row?.numberHash).toBe(numberHash);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
    expect(await types()).toContainEqual({
      type: "beta.waitlist_accepted",
      reason: "by_ref",
    });
    // Accepting again refuses, and prints no address: it is gone.
    const again = await run(["beta", "accept", ref, "--reason", "Again"], {
      overrides: atInternal,
    });
    expect(again.code).toBe(1);
    expect(again.err).toContain("already accepted");
    expect(again.out).not.toContain(email);
    expect(sent).toEqual([]);
  });

  it("has deleted the address even if the command stops right after the place is given", async () => {
    await joined(true);
    // The process dies at the first line it prints after the accept, before any address is shown.
    const stopped = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
      print: (line) => {
        if (line.includes("accepted in")) throw new Error("stopped");
      },
    }).catch(() => undefined);
    expect(stopped?.code).not.toBe(0);
    expect(await database.select().from(betaInvites)).toHaveLength(1);
    const [entry] = await database.select().from(waitlistEntries);
    expect(entry?.sealedEmail).toBeNull();
    expect(sent).toEqual([]);
  });

  it("never takes a stranger's email typed later with someone's number: the address is bound when the entry is made (OBR5)", async () => {
    await joined("owner@example.com");
    // Anyone can type a number on the page, with an address of their own: a later join renews the
    // entry and leaves its address as it was.
    await joined("stranger@example.com");
    const accepted = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    expect(accepted.code).toBe(0);
    expect(sent).toEqual([]);
    expect(accepted.out).toContain("left: o•••@example.com");
    expect(accepted.out).not.toContain("stranger");
    expect(accepted.out).toContain(unproven);

    await database.delete(betaInvites);
    await leaveWaitlist(database, {
      numberHashes: [numberHash],
      now,
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    });
    await joined("another@example.com");
    const again = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    expect(again.code).toBe(0);
    expect(sent).toEqual([]);
    expect(again.out).toContain("left: a•••@example.com");
    expect(again.out).toContain(unproven);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
  });

  it("gives the place by number too", async () => {
    await joined(false);
    const accepted = await run(
      ["beta", "accept", number, "--reason", "Chosen"],
      {
        overrides: atInternal,
      }
    );
    expect(accepted.code).toBe(0);
    expect(await types()).toContainEqual({
      type: "beta.waitlist_accepted",
      reason: "by_number",
    });
  });

  it("prints the email's words when the entry has no email, and says so", async () => {
    await joined(false);
    const accepted = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain("This entry left no email");
    expect(accepted.out).toContain("You're in");
    expect(accepted.out).not.toContain("to: ");
    expect(sent).toEqual([]);
  });

  it("gives a place in a market at waitlist by raising it, and past a full cap, and refuses a number not on the list (CBA8)", async () => {
    await joined(true);
    // au at the file's waitlist: the place raises it to internal by a row of its own.
    const closed = await run(["beta", "accept", ref, "--reason", "Chosen"]);
    expect(closed.err).toBe("");
    expect(closed.code).toBe(0);
    expect(closed.out).toContain("now at internal by the place's own row");
    const status = (await database.select().from(controlPlaneOverrides)).find(
      (entry) => entry.path === "markets.au.status"
    );
    expect(status?.value).toBe("internal");
    // A full cap of its own no longer stops a founders' place: the file's one ceiling does.
    const second = await joinedAs("+61412345670", "AU", "au");
    const full = await run(["beta", "accept", second, "--reason", "Chosen"], {
      overrides: JSON.stringify({
        "markets.au.status": "internal",
        "markets.au.beta.inviteCap": 0,
      }),
    });
    expect(full.err).toBe("");
    expect(full.code).toBe(0);
    const stranger = await run(
      ["beta", "accept", "+61412345679", "--reason", "Chosen"],
      {
        overrides: atInternal,
      }
    );
    expect(stranger.code).toBe(1);
    expect(stranger.err).toContain("not on the waitlist");
    expect(sent).toEqual([]);
    expect(await database.select().from(betaInvites)).toHaveLength(2);
  });

  it("still gives a place at a market standing at beta (LB2's testers)", async () => {
    await joined(false);
    const accepted = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atBeta,
    });
    expect(accepted.code).toBe(0);
  });

  it("never gives a place where a rail that moves money is on (FD1's exception, CBT2)", async () => {
    await joined(false);
    const railsOn = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: JSON.stringify({
        "markets.au.status": "internal",
        "markets.au.features.paymentRails": true,
        "markets.au.payments.railsAt": ["internal"],
      }),
    });
    expect(railsOn.code).toBe(1);
    expect(railsOn.err).toContain("a tester never gets one");
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  });

  it("never turns a rail that moves money on where a live place waits, spent or not (CBA14)", async () => {
    await joined(false);
    expect(
      (
        await run(["beta", "accept", ref, "--reason", "Chosen"], {
          overrides: atInternal,
        })
      ).code
    ).toBe(0);
    const rails = await run(
      [
        "payment-rails",
        "on",
        "--market",
        "au",
        "--status",
        "internal",
        "--reason",
        "Try",
      ],
      { overrides: atInternal }
    );
    expect(rails.code).toBe(1);
    expect(rails.err).toContain("closed-beta testers or places");
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("sends the acceptance email from the product's own sender with --send, before the address goes, on the ledger by a hash of it (CBA14)", async () => {
    await joined(true);
    const accepted = await run(
      ["beta", "accept", ref, "--reason", "Chosen", "--send"],
      { overrides: atInternal }
    );
    expect(accepted.err).toBe("");
    expect(accepted.code).toBe(0);
    expect(sent).toHaveLength(1);
    const body = z
      .object({ from: z.unknown(), to: z.unknown(), subject: z.string() })
      .parse(JSON.parse(sent[0]?.body ?? "{}"));
    expect(JSON.stringify(body.from)).toContain("welcome@in.agent.example");
    expect(JSON.stringify(body.to)).toContain(email);
    expect(body.subject).toContain("You're in");
    expect(accepted.out).toContain("The acceptance email went from welcome@");
    expect(accepted.out).not.toContain(email);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
    const ledger = (await types()).find(
      (entry) => entry.type === "beta.acceptance_sent"
    );
    expect(ledger?.reason).toMatch(/^sent\.[0-9a-f]{32}$/u);
    expect(
      JSON.stringify(await database.select().from(auditEvents))
    ).not.toContain(email);
  });

  it("refuses accept and resend where this deployment names no public address of its own for the email's link, changing nothing", async () => {
    await joined(true);
    const refused = await run(
      ["beta", "accept", ref, "--reason", "Chosen", "--send"],
      { overrides: atInternal, unset: ["BETTER_AUTH_URL"] }
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("set BETTER_AUTH_URL");
    expect(refused.err).toContain("Nothing was changed");
    expect(sent).toEqual([]);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(true);
  });

  it("keeps the place and the address when the send fails, and beta resend tries once more (CBA14)", async () => {
    const sentRows = async () =>
      (await types()).filter((entry) => entry.type === "beta.acceptance_sent")
        .length;
    const before = await sentRows();
    await joined(true);
    const failing: typeof fetch = (input, init) => {
      sent.push({
        url: input instanceof Request ? input.url : String(input),
        body: z.string().catch("").parse(init?.body),
      });
      return Promise.resolve(new Response("{}", { status: 500 }));
    };
    // The mail adapter reaches the vendor by the process's own fetch, as the vendor refuses it here.
    vi.stubGlobal("fetch", failing);
    const accepted = await run(
      ["beta", "accept", ref, "--reason", "Chosen", "--send"],
      { overrides: atInternal, fetch: failing }
    );
    vi.stubGlobal("fetch", fakeResend);
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain("The acceptance email was not sent");
    expect(accepted.out).toContain("pnpm ctl beta resend");
    const [row] = await database.select().from(betaInvites);
    expect(row?.revokedAt).toBeNull();
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(true);
    expect(await sentRows()).toBe(before);
    sent = [];
    const again = await run(["beta", "resend", row?.id ?? ""], {
      overrides: atInternal,
    });
    expect(again.err).toBe("");
    expect(again.code).toBe(0);
    expect(sent).toHaveLength(1);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
    expect(await sentRows()).toBe(before + 1);
    // Once sent, nothing is kept to send again.
    const twice = await run(["beta", "resend", row?.id ?? ""], {
      overrides: atInternal,
    });
    expect(twice.code).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("refuses --send where the person's own market's data policy keeps the mail vendor out, changing nothing (OBR6)", async () => {
    const brazil = "+5511912345678";
    await joinWaitlist(database, {
      numberHash: subjectHash("waitlist", brazil),
      number: brazil,
      country: "BR",
      market: "br",
      consentWording: "c".repeat(16),
      now,
      secretEncryptionKey: secret,
      keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
      email,
    });
    const br = `w-${subjectHash("waitlist", brazil).slice(0, 8)}`;
    const refused = await run(
      ["beta", "accept", br, "--reason", "Chosen", "--send"],
      { overrides: hostEnv() }
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("br's data policy does not allow");
    expect(refused.err).toContain("Nothing was changed");
    expect(sent).toEqual([]);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  });

  it("sends once when two resends race, and never for a place that ran out unspent (OBR5, OBR9)", async () => {
    await joined(true);
    vi.stubGlobal("fetch", refusing);
    await run(["beta", "accept", ref, "--reason", "Chosen", "--send"], {
      overrides: atInternal,
      fetch: refusing,
    });
    vi.stubGlobal("fetch", fakeResend);
    sent = [];
    const [row] = await database.select().from(betaInvites);
    const id = row?.id ?? "";
    const both = await Promise.all([
      run(["beta", "resend", id], { overrides: atInternal }),
      run(["beta", "resend", id], { overrides: atInternal }),
    ]);
    expect(
      both.map((each) => each.code).toSorted((left, right) => left - right)
    ).toEqual([0, 1]);
    expect(sent).toHaveLength(1);
    // A place out of date and unspent tells nobody of anything.
    await database.delete(betaInvites);
    await database.delete(waitlistEntries);
    await joined(true);
    vi.stubGlobal("fetch", refusing);
    await run(["beta", "accept", ref, "--reason", "Chosen", "--send"], {
      overrides: atInternal,
      fetch: refusing,
    });
    vi.stubGlobal("fetch", fakeResend);
    sent = [];
    await database.update(betaInvites).set({
      issuedAt: new Date(now - 2 * 86_400_000),
      expiresAt: new Date(now - 1000),
    });
    const [stale] = await database.select().from(betaInvites);
    const late = await run(["beta", "resend", stale?.id ?? ""], {
      overrides: atInternal,
    });
    expect(late.code).toBe(1);
    expect(sent).toEqual([]);
  });

  it("asks for a test-user entry while no publishing date is set, as shipped", async () => {
    expect(googleTesting.publishedAt).toBeUndefined();
    await joined(false);
    const accepted = await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    expect(accepted.out).toContain("add their Google address as a test user");
    expect(accepted.out).not.toContain("Google needs no test-user entry");
  });

  it("says Google needs no test-user entry once the app's publishing is dated (answer (g))", async () => {
    // SAFETY: the setting is a plain object at run time; only its type marks the field readonly,
    // and the finally below puts it back as shipped.
    const setting = googleTesting as { publishedAt: string | undefined };
    setting.publishedAt = "2026-01-01T00:00:00Z";
    try {
      await joined(false);
      const accepted = await run(
        ["beta", "accept", ref, "--reason", "Chosen"],
        { overrides: atInternal }
      );
      expect(accepted.out).toContain("Google needs no test-user entry");
      expect(accepted.out).not.toContain(
        "add their Google address as a test user"
      );
    } finally {
      setting.publishedAt = undefined;
    }
  });

  it("takes the place back by the entry's reference", async () => {
    await joined(false);
    await run(["beta", "accept", ref, "--reason", "Chosen"], {
      overrides: atInternal,
    });
    const revoked = await run(
      ["beta", "revoke", ref, "--reason", "Changed our minds"],
      {
        overrides: atInternal,
      }
    );
    expect(revoked.code).toBe(0);
    expect(revoked.out).toContain("Nobody can spend it now");
    const [row] = await database.select().from(betaInvites);
    expect(row?.revokedAt).not.toBeNull();
  });
});

/** A waitlist entry for another number, kept as the waitlist page keeps it. */
async function joinedAs(who: string, country: string, market: string) {
  await joinWaitlist(database, {
    numberHash: subjectHash("waitlist", who),
    number: who,
    country,
    market,
    consentWording: "c".repeat(16),
    now,
    secretEncryptionKey: secret,
    keyring: readAuditKeyring((name) => ledgerKeys.get(name), true).keyring,
    email: undefined,
  });
  return `w-${subjectHash("waitlist", who).slice(0, 8)}`;
}

/** The host's own env since CBA5: the markets the file opens to testers, at internal. */
const hostEnv = (more: Readonly<Record<string, JsonValue>> = {}) =>
  JSON.stringify({
    "markets.closed-beta.status": "internal",
    "markets.et.status": "internal",
    "markets.au.status": "internal",
    ...more,
  });

describe("pnpm ctl beta accept, from a country that takes no testers (CBA4)", () => {
  const ghana = "+233241234567";

  it("seats a +233 waitlist entry in closed-beta with no file change", async () => {
    const gh = await joinedAs(ghana, "GH", "gh");
    const accepted = await run(["beta", "accept", gh, "--reason", "Ghana"], {
      overrides: hostEnv(),
    });
    expect(accepted.err).toBe("");
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain(
      "Their number places them in gh, which takes no testers; their place is in closed-beta (49 of 50 places left in every market together)."
    );
    expect(accepted.out).toContain(`${gh} accepted in closed-beta`);
    expect(accepted.out).not.toContain("241234567");
    const [row] = await database.select().from(betaInvites);
    expect(row?.market).toBe("closed-beta");
    expect(row?.seatedFrom).toBe("gh");
    expect(await types()).toContainEqual({
      type: "beta.waitlist_accepted",
      reason: "by_ref.from.gh",
    });
    // Nothing about gh itself changed: no row, no status, no cap.
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
    const listed = await run(["beta", "list", "--market", "closed-beta"], {
      overrides: hostEnv(),
    });
    expect(listed.out).toContain("from gh");
    const checked = await run(["beta", "check", "+233241234568"], {
      overrides: hostEnv(),
    });
    expect(checked.out).toContain(
      "A place from the waitlist is seated in closed-beta, from gh: 49 of 50 places left in every market together."
    );
    expect(sent).toEqual([]);
  });

  it("keeps au and et numbers in their own market", async () => {
    const et = await joinedAs("+251911234567", "ET", "et");
    await joined(false);
    expect(
      (
        await run(["beta", "accept", et, "--reason", "Ethiopia"], {
          overrides: hostEnv(),
        })
      ).code
    ).toBe(0);
    expect(
      (
        await run(["beta", "accept", ref, "--reason", "Australia"], {
          overrides: hostEnv(),
        })
      ).code
    ).toBe(0);
    const rows = await database.select().from(betaInvites);
    expect(
      rows
        .map((row) => `${row.market} from ${row.seatedFrom ?? "nowhere else"}`)
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["au from nowhere else", "et from nowhere else"]);
  });

  it("places a us number in us itself at internal with no cap of its own, never in closed-beta (CBA8)", async () => {
    const us = await joinedAs("+13125552671", "US", "us");
    const placed = await run(["beta", "accept", us, "--reason", "US"], {
      overrides: hostEnv({ "markets.us.status": "internal" }),
    });
    expect(placed.err).toBe("");
    expect(placed.code).toBe(0);
    expect(placed.out).toContain(
      "Their place is in their own market, us, which keeps every rule of its own"
    );
    expect(placed.out).not.toContain("closed-beta");
    const [row] = await database.select().from(betaInvites);
    expect(row?.market).toBe("us");
    expect(row?.seatedFrom).toBeNull();
    // Already at internal by the env: no status row of its own.
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("places a number from a law-read market at waitlist in its own market, raising it by the place's own row (CBA8)", async () => {
    const ng = await joinedAs("+2348031234567", "NG", "ng");
    const placed = await run(["beta", "accept", ng, "--reason", "Nigeria"], {
      overrides: hostEnv(),
    });
    expect(placed.err).toBe("");
    expect(placed.code).toBe(0);
    const [row] = await database.select().from(betaInvites);
    expect(row?.market).toBe("ng");
    const rows = await database.select().from(controlPlaneOverrides);
    expect(rows.map((entry) => [entry.path, entry.value])).toEqual([
      ["markets.ng.status", "internal"],
    ]);
  });

  it("never raises a market whose status a row or the env set, a kill included (CBA8)", async () => {
    const ng = await joinedAs("+2348031234567", "NG", "ng");
    const refused = await run(["beta", "accept", ng, "--reason", "Nigeria"], {
      overrides: hostEnv({ "markets.ng.status": "waitlist" }),
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("which a place never overrides");
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  });

  it("refuses +380, +90, +7, +98, +853, a +383 Kosovo number and an invalid number, writing nothing (CBA14)", async () => {
    const cases = [
      // Sanctioned, fully or partly: the founders keep every one out (their ruling of 2026-12-07).
      ["+380501234567", "UA", "ua", "sanctions"],
      ["+905321234567", "TR", "tr", "sanctions"],
      ["+79161234567", "RU", "ru", "sanctions"],
      ["+989121234567", "IR", "ir", "sanctions"],
      // The model vendor refuses it.
      ["+85366123456", "MO", "mo", "model vendor does not serve it"],
      // Kosovo has a row of its own since OBR2: partly sanctioned and refused by the vendor.
      ["+38344123456", "XK", "xk", "sanctions"],
    ] as const;
    const seen: { who: string; code: number; said: boolean }[] = [];
    for (const [who, country, market, why] of cases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One entry at a time, on one database.
      const entry = await joinedAs(who, country, market);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One command at a time, on one database.
      const refused = await run(["beta", "accept", entry, "--reason", "Try"], {
        overrides: hostEnv(),
      });
      seen.push({
        who,
        code: refused.code,
        said:
          refused.err.includes("Nothing was changed") &&
          refused.err.includes(why) &&
          refused.err.includes("Configuration cannot change this"),
      });
    }
    expect(seen).toEqual(cases.map(([who]) => ({ who, code: 1, said: true })));
    const invalid = await run(["beta", "accept", "+2331", "--reason", "Try"], {
      overrides: hostEnv(),
    });
    expect(invalid.code).toBe(2);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("seats +1787, +966, a 514 Québec number, a German, a British and a Brazilian number in closed-beta by one command each, with no row on their own market (CBA14)", async () => {
    const cases = [
      ["+17872345678", "PR", "pr"],
      ["+966501234567", "SA", "sa"],
      ["+15142345678", "CA", "ca-qc"],
      ["+4915123456789", "DE", "eu"],
      ["+447911123456", "GB", "uk"],
      ["+5511912345678", "BR", "br"],
    ] as const;
    for (const [who, country, market] of cases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One entry at a time, on one database.
      const entry = await joinedAs(who, country, market);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One command at a time, on one database.
      const placed = await run(["beta", "accept", entry, "--reason", "Try"], {
        overrides: hostEnv(),
      });
      expect({ who, code: placed.code, err: placed.err }).toEqual({
        who,
        code: 0,
        err: "",
      });
    }
    const rows = await database.select().from(betaInvites);
    expect(
      rows
        .map((row) => `${row.market} from ${row.seatedFrom ?? "nowhere"}`)
        .toSorted()
    ).toEqual(
      cases.map(([, , market]) => `closed-beta from ${market}`).toSorted()
    );
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("refuses when every place the file allows is taken, in every market together (CBA8)", async () => {
    const gh = await joinedAs(ghana, "GH", "gh");
    // The file's ceiling, filled by live places elsewhere: open ones and spent ones count.
    await database.insert(betaInvites).values(
      Array.from({ length: 50 }, (_, index) => ({
        market: index % 2 === 0 ? "au" : "et",
        codeHash: index.toString(16).padStart(64, "0"),
        issuedBy: "test-operator",
        issuedAt: new Date(now),
        expiresAt: new Date(now + 86_400_000),
        acceptedAt: index % 3 === 0 ? new Date(now) : null,
        acceptedBy: index % 3 === 0 ? "c".repeat(32) : null,
      }))
    );
    const full = await run(["beta", "accept", gh, "--reason", "One"], {
      overrides: hostEnv(),
    });
    expect(full.code).toBe(1);
    expect(full.err).toContain("every place the file allows is taken");
    expect(await database.select().from(betaInvites)).toHaveLength(50);
  });

  it("takes a seated place back, as any other", async () => {
    const gh = await joinedAs(ghana, "GH", "gh");
    await run(["beta", "accept", gh, "--reason", "Ghana"], {
      overrides: hostEnv(),
    });
    const revoked = await run(
      ["beta", "revoke", gh, "--reason", "Changed our minds"],
      {
        overrides: hostEnv(),
      }
    );
    expect(revoked.code).toBe(0);
    const [row] = await database.select().from(betaInvites);
    expect(row?.revokedAt).not.toBeNull();
  });
});

describe("pnpm ctl set in production, around the closed beta (CBA6)", () => {
  const hash = "b".repeat(32);

  it("refuses a seat or an added country by set, at every path that can carry one", async () => {
    for (const [path, value] of [
      ["markets.closed-beta.beta.seats", JSON.stringify({ [hash]: "gh" })],
      [`markets.closed-beta.beta.seats.${hash}`, "gh"],
      [
        "markets.closed-beta.beta",
        JSON.stringify({
          allowlist: [],
          inviteCap: 10,
          seats: { [hash]: "gh" },
        }),
      ],
      ["markets.closed-beta.beta.seatsFrom", JSON.stringify(["gh", "us"])],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One command at a time, on one database.
      const refused = await run(["set", path, value, "--reason", "Try"], {
        overrides: hostEnv(),
      });
      // The list is the file's alone either way, and its kill is beta stop (CBA10).
      const way = path.endsWith("seatsFrom")
        ? "pnpm ctl beta stop"
        : "pnpm ctl beta accept";
      expect({
        path,
        code: refused.code,
        named: refused.err.includes(way),
      }).toEqual({ path, code: 1, named: true });
    }
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });

  it("refuses raising a market a row alone cannot keep past the release doctor's backup check, naming beta accept", async () => {
    const env = hostEnv({
      cell: {
        id: "au-1",
        atRest: "AU",
        metadata: "AU",
        backups: [{ id: "off-host", atRest: "country:IN" }],
      },
      "markets.closed-beta.dataPolicy.allowAtRestIn": [
        "US",
        "AU",
        "country:IN",
      ],
      "markets.closed-beta.dataPolicy.allowMetadataIn": ["US", "GLOBAL", "AU"],
      "markets.et.dataPolicy.allowAtRestIn": ["US", "AU", "country:IN"],
      "markets.et.dataPolicy.allowMetadataIn": ["US", "GLOBAL", "AU"],
      "markets.au.dataPolicy.allowAtRestIn": ["US", "AU", "country:IN"],
      "markets.au.dataPolicy.allowMetadataIn": ["US", "GLOBAL", "AU"],
    });
    const refused = await run(
      ["set", "markets.gh.status", "internal", "--reason", "One tester"],
      { overrides: env }
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("RBB3");
    expect(refused.err).toContain("pnpm ctl beta accept");
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
    // A kill still goes through.
    const kill = await run(
      ["set", "markets.et.status", "waitlist", "--reason", "Pause"],
      { overrides: env }
    );
    expect(kill.err).toBe("");
    expect(kill.code).toBe(0);
  });

  it("refuses putting a partly sanctioned market at internal by one row, as no source may raise a refused market, and any row that changes what the file reads a market as (CBA14)", async () => {
    const env = hostEnv({
      cell: {
        id: "au-1",
        atRest: "AU",
        metadata: "AU",
        backups: [{ id: "off-host", atRest: "country:IN" }],
        placesAtInternal: true,
      },
    });
    for (const market of ["ua", "ml", "af", "tr"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One command at a time, on one database.
      const refused = await run(
        ["set", `markets.${market}.status`, "internal", "--reason", "Try"],
        { overrides: env }
      );
      expect({
        market,
        code: refused.code,
        named: refused.err.includes(
          `markets.${market}.status opens a place a vendor or a sanction denies`
        ),
      }).toEqual({ market, code: 1, named: true });
    }
    const reading = await run(
      ["set", "markets.ua.beta.reading", "own", "--reason", "Try"],
      { overrides: env }
    );
    expect(reading.code).toBe(1);
    expect(reading.err).toContain("markets.ua.beta.reading");
    expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
  });
});

describe("pnpm ctl beta accept, set and stop: places as live settings (CBA8 to CBA14)", () => {
  const brazil = "+5511912345678";
  const rowsNow = async () =>
    (await database.select().from(controlPlaneOverrides))
      .map((entry) => [entry.path, entry.value] as const)
      .toSorted(([left], [right]) => left.localeCompare(right));

  it("takes no residency override any more: the flag is refused, and a Brazilian number is seated like the rest (CBA14)", async () => {
    const br = await joinedAs(brazil, "BR", "br");
    const flag = await run(
      [
        "beta",
        "accept",
        br,
        "--reason",
        "Brazil",
        "--override-residency",
        "founder 2026-12-07",
      ],
      { overrides: hostEnv() }
    );
    expect(flag.code).toBe(2);
    expect(await database.select().from(betaInvites)).toHaveLength(0);
    const given = await run(["beta", "accept", br, "--reason", "Brazil"], {
      overrides: hostEnv(),
    });
    expect(given.err).toBe("");
    const [row] = await database.select().from(betaInvites);
    expect(row).toMatchObject({ market: "closed-beta", seatedFrom: "br" });
    expect(await rowsNow()).toEqual([]);
  });

  it("counts founder level's most under the lock over every place, ten at once (CBA12, CBA14)", async () => {
    expect(closedBeta.founderLevelMax).toBe(10);
    await database.insert(betaInvites).values(
      Array.from({ length: 9 }, (_, index) => ({
        market: "et",
        codeHash: (index + 100).toString(16).padStart(64, "0"),
        issuedBy: "test-operator",
        issuedAt: new Date(now),
        expiresAt: new Date(now + 86_400_000),
        level: "founder",
      }))
    );
    const env = { overrides: hostEnv({ "markets.ng.status": "internal" }) };
    const tenth = await joinedAs("+2348031234567", "NG", "ng");
    const given = await run(
      ["beta", "accept", tenth, "--reason", "Tenth", "--as", "founder"],
      env
    );
    expect(given.err).toBe("");
    const eleventh = await joinedAs("+2348031234568", "NG", "ng");
    const refused = await run(
      ["beta", "accept", eleventh, "--reason", "Eleventh", "--as", "founder"],
      env
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("10 places already stand at founder level");
    expect(await database.select().from(betaInvites)).toHaveLength(10);
  });

  it("gives a place at founder level with no window, at most the file's few, and sets each term by command on the ledger", async () => {
    const ng = await joinedAs("+2348031234567", "NG", "ng");
    const placed = await run(
      [
        "beta",
        "accept",
        ng,
        "--reason",
        "Nigeria",
        "--as",
        "founder",
        "--days",
        "30",
      ],
      { overrides: hostEnv({ "markets.ng.status": "internal" }) }
    );
    expect(placed.err).toBe("");
    expect(placed.out).toContain("At founder level");
    const [row] = await database.select().from(betaInvites);
    expect(row?.level).toBe("founder");
    expect(row?.windowDays).toBeNull();
    const id = row?.id ?? "";
    const env = { overrides: hostEnv({ "markets.ng.status": "internal" }) };
    const tester = await run(
      [
        "beta",
        "set",
        id,
        "--reason",
        "back to tester",
        "--level",
        "tester",
        "--window",
        "45",
        "--day",
        "2",
      ],
      env
    );
    expect(tester.err).toBe("");
    expect(tester.out).toContain(
      "tester level; a day of $2.00; a window of 45 days"
    );
    const above = await run(
      ["beta", "set", id, "--reason", "Try", "--day", "40"],
      env
    );
    expect(above.code).toBe(1);
    expect(above.err).toContain("above ng's own day");
    const unknown = await run(
      ["beta", "set", id, "--reason", "Try", "--off", "notAFeature"],
      env
    );
    expect(unknown.code).toBe(2);
    const off = await run(
      [
        "beta",
        "set",
        id,
        "--reason",
        "No pictures",
        "--off",
        "imageGeneration",
        "--pause",
      ],
      env
    );
    expect(off.out).toContain("off for them: imageGeneration; paused");
    const on = await run(
      [
        "beta",
        "set",
        id,
        "--reason",
        "Back",
        "--on",
        "imageGeneration",
        "--resume",
        "--window",
        "none",
      ],
      env
    );
    expect(on.out).toContain("no window");
    expect(on.out).not.toContain("paused");
    const [after] = await database.select().from(betaInvites);
    expect(after).toMatchObject({
      level: "tester",
      dayMicros: 2_000_000,
      featuresOff: null,
      pausedAt: null,
      windowDays: null,
    });
    expect(
      (await types()).filter((entry) => entry.type === "beta.terms_changed")
    ).toHaveLength(3);
    // ctl set never writes a tester's terms itself (CBA12).
    const set = await run(
      [
        "set",
        "markets.ng.beta.terms",
        JSON.stringify({ ["d".repeat(32)]: { level: "founder" } }),
        "--reason",
        "Try",
      ],
      env
    );
    expect(set.code).toBe(1);
    expect(set.err).toContain("pnpm ctl beta set");
  });

  it("stops one market's places by a row naming only that market, and vendor-countries --apply writes the same kind (CBA10)", async () => {
    const stopped = await run(
      ["beta", "stop", "gh", "--reason", "Pause Ghana"],
      {
        overrides: hostEnv(),
      }
    );
    expect(stopped.err).toBe("");
    expect(await rowsNow()).toEqual([["markets.gh.beta.placesStopped", true]]);
    const gh = await joinedAs("+233241234567", "GH", "gh");
    const refused = await run(["beta", "accept", gh, "--reason", "Ghana"], {
      overrides: hostEnv(),
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("stopped, by a kill");
    await database.delete(controlPlaneOverrides);
    // The vendor's list drops Ethiopia: its places stop by the same kind of row.
    const names = countryTable
      .filter((entry) => entry.openaiSupported === true && entry.iso2 !== "ET")
      .map((entry) => entry.name);
    const page = `<html><article id="mainContent" class="prose"><ul>${names
      .map((name) => `<li>${name}</li>`)
      .join("")}</ul></article></html>`;
    await run(
      ["vendor-countries", "--apply", "--reason", "Vendor dropped ET"],
      {
        overrides: JSON.stringify({ "markets.closed-beta.status": "internal" }),
        fetch: () => Promise.resolve(new Response(page)),
      }
    );
    expect(await rowsNow()).toContainEqual([
      "markets.et.beta.placesStopped",
      true,
    ]);
    expect((await rowsNow()).map(([path]) => path)).not.toContain(
      "markets.closed-beta.beta.seatsFrom"
    );
  });

  it("stops a held market's places when the vendor drops one of its countries, though no row may move its status (OBR1)", async () => {
    expect(controlPlane.markets.eu?.status).toBe("hold");
    const names = countryTable
      .filter((entry) => entry.openaiSupported === true && entry.iso2 !== "DE")
      .map((entry) => entry.name);
    const page = `<html><article id="mainContent" class="prose"><ul>${names
      .map((name) => `<li>${name}</li>`)
      .join("")}</ul></article></html>`;
    const applied = await run(
      ["vendor-countries", "--apply", "--reason", "Vendor dropped DE"],
      {
        overrides: JSON.stringify({ "markets.closed-beta.status": "internal" }),
        fetch: () => Promise.resolve(new Response(page)),
      }
    );
    // It still exits 1, for a person to look, and no refusal stopped it before the kill.
    expect(applied.code).toBe(1);
    expect(applied.err).not.toContain("loosen");
    expect(await rowsNow()).toEqual([["markets.eu.beta.placesStopped", true]]);
  });
});

/** The mail vendor refusing every send, as a failed send looks. */
const refusing: typeof fetch = () =>
  Promise.resolve(new Response("{}", { status: 500 }));

/** A made-up subject hash, one digit over. */
function subject(n: number) {
  return String(n).repeat(32);
}

describe("the release doctor on derive's own output, with one place of each kind (CBA9, CBA14)", () => {
  /** `server.sh derive`'s line: the script run by tsx, as the release runs it. */
  const derived = z.record(z.string(), z.json()).parse(
    JSON.parse(
      execFileSync("node_modules/.bin/tsx", ["deploy/au-host/derive.ts"], {
        encoding: "utf8",
      })
    )
  );

  async function placesOfEachKind(
    more: readonly (readonly [string, JsonValue])[] = []
  ) {
    const rows = [
      // Seats in the market of places alone: from a held market (a German number, eu), from
      // Brazil's stricter residency and from a vendor-unconfirmed country (pr) (CBA14).
      [
        "markets.closed-beta.beta.allowlist",
        [subject(1), subject(3), subject(4)],
      ],
      [
        "markets.closed-beta.beta.seats",
        { [subject(1)]: "eu", [subject(3)]: "br", [subject(4)]: "pr" },
      ],
      // A place in its own market, raised by its own row (CBA8).
      ["markets.ng.status", "internal"],
      ["markets.ng.beta.allowlist", [subject(2)]],
      ...more,
    ] as const;
    await database.insert(controlPlaneOverrides).values(
      rows.map(([path, value]) => ({
        path,
        value: jsonValueSchema.parse(value),
        updatedBy: "test-operator",
        reason: "One place of each kind",
      }))
    );
  }

  async function backupStops(env: Readonly<Record<string, JsonValue>>) {
    const doctor = await run(["doctor", "--production", "--json"], {
      overrides: JSON.stringify(env),
      fetch: () => Promise.resolve(new Response("", { status: 404 })),
    });
    // `--json` gives the split of RLG1: what stops, then the notes.
    const { stopping } = z
      .looseObject({
        stopping: z.array(
          z.looseObject({
            kind: z.string(),
            stops: z.boolean(),
            market: z.string().optional(),
            detail: z.string(),
          })
        ),
      })
      .parse(JSON.parse(doctor.out));
    return stopping
      .filter((item) => item.stops && item.detail.includes("RBB3"))
      .map((item) => item.market);
  }

  it("emits the cell's allowance, and the backup check passes every place it serves", async () => {
    expect(derived.cell).toMatchObject({ placesAtInternal: true });
    await placesOfEachKind();
    expect(await backupStops(derived)).toEqual([]);
  });

  it("never serves a partly sanctioned market a row put at internal: the row is refused, so the backup check has nothing there (CBA14)", async () => {
    await placesOfEachKind([["markets.ua.status", "internal"]]);
    expect(await backupStops(derived)).toEqual([]);
    const status = await run(["get", "markets.ua.status"], {
      overrides: JSON.stringify(derived),
    });
    expect(status.out).toContain("waitlist");
  });

  it("stops as on 7 December without the allowance, naming the markets a place raised", async () => {
    await placesOfEachKind();
    const without = {
      ...derived,
      cell: {
        ...jsonObjectSchema.parse(derived.cell),
        placesAtInternal: false,
      },
    };
    expect(
      (await backupStops(without)).toSorted((left = "", right = "") =>
        left.localeCompare(right)
      )
    ).toEqual(["ng"]);
  });
});

/**
 * The acceptance email's words (the onboarding polish, OB-2), as a tester reads them: a link to tap
 * straight to the sign-up page, which chat app it runs in and its steps as the page and the door
 * ask them, for the ways the page offers their market (the page's own rule, `appsOpenIn`), the
 * line about Google's unverified screen the chat says, that replies are not read, and what the
 * days mean. Made-up numbers.
 */
describe("the acceptance email's words (OB-2)", () => {
  const india = "+919876543210";
  const inMarket = controlPlane.markets.in;
  const mail = (
    apps: Parameters<typeof acceptanceEmail>[0]["apps"],
    window?: number
  ) =>
    acceptanceEmail({
      copy: controlPlane.copy,
      name: controlPlane.product.name,
      link: new URL(landingSite.startPath, appOrigin).href,
      masked: maskedNumber(india),
      apps,
      days: closedBeta.grantDays,
      window,
    });

  it("carries a link straight to the sign-up page on the app's own address, never the bare landing domain", () => {
    const { text } = mail(["telegram"]);
    expect(text).toContain(`${appOrigin}/`);
    expect(text).toMatch(/https:\/\/\S+/u);
    expect(text).not.toMatch(/go to ultraagenthq\.com|tap Start a chat/u);
  });

  it("gives Telegram's steps where Telegram is the page's only way in for India, and says Telegram is needed", () => {
    // The page's own rule on the market's switch and this deployment's doors: iMessage has no line.
    const apps = appsOpenIn(inMarket?.channels ?? {}, {
      telegram: true,
      imessage: false,
    });
    expect(apps).toEqual(["telegram"]);
    const { subject: title, text } = mail(apps);
    expect(title).toBe("You're in: UltraAgent closed beta");
    expect(text).toContain(
      "UltraAgent runs in Telegram, which is free: install it first if you don't have it."
    );
    expect(text).toContain("+91 9•• ••• 210");
    expect(text).toContain(
      "tap Continue, then Open Telegram. In Telegram, tap Start, then Agree and share my number, and confirm."
    );
    expect(text).not.toMatch(/iMessage|send the message it opens/u);
    expect(text).not.toMatch(/no password and no code/u);
  });

  it("follows the channels that are on: iMessage's steps where only it opens, both where both do", () => {
    const imessage = mail(["imessage"]).text;
    expect(imessage).toContain("runs in iMessage, on an iPhone.");
    expect(imessage).toContain("Text UltraAgent in iMessage");
    expect(imessage).not.toContain("Telegram");
    const both = mail(["telegram", "imessage"]).text;
    expect(both).toContain("Text UltraAgent in iMessage");
    expect(both).toContain("tap Open Telegram");
    // A market whose iMessage switch a row turned off gives Telegram's alone, doors and all.
    expect(
      appsOpenIn(
        { telegram: { enabled: true }, imessage: { enabled: false } },
        { telegram: true, imessage: true }
      )
    ).toEqual(["telegram"]);
  });

  it("warns of Google's unverified screen in the chat's own words, says replies aren't read, and where to ask", () => {
    const { text } = mail(["telegram"]);
    expect(text).toContain(
      `When you connect your Google account, ${controlPlane.copy.connect.googleUnverified.replaceAll("{{name}}", "UltraAgent")}`
    );
    expect(text).toContain("tick every box");
    expect(text).toContain("Replies to this email aren't read.");
    expect(text).toContain("ask me anything in the chat");
  });

  it("says plainly what the days mean: how long the place waits, and whether access then runs out", () => {
    const open = mail(["telegram"]).text;
    expect(open).toContain(
      `Your place waits ${String(closedBeta.grantDays)} days for you to start, then it lapses. Once you start, it doesn't run out.`
    );
    const windowed = mail(["telegram"], 30).text;
    expect(windowed).toContain("Once you start, it's yours for 30 days.");
    expect(windowed).not.toContain("doesn't run out");
    // Every placeholder is filled.
    expect(`${open}${windowed}`).not.toMatch(/\{\{/u);
  });
});
