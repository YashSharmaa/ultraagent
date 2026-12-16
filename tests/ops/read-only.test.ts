/**
 * The console reads, and makes exactly the writes named here (the registry design's D1, step 2;
 * decisions PRG13 and PRG117 to PRG122): signing in and out, the ledger's own rows, the limit on
 * signing in, and a founder's four changes to the prompt registry (propose, approve, activate and
 * roll back) on one route, `POST /ops/prompts/change/<id>`, behind the operator's sitting, a
 * founder's own sign-in to it and a form token, through the same functions `pnpm ctl prompt` calls;
 * and a founder's invite, removal, block or unblock of a lead on the landing site's list, or block
 * or unblock of an email domain, on `POST /ops/waitlist/change`, behind the same checks, through
 * the functions `pnpm ctl beta waitlist` shares (WLM35, WLA8, WLA9). Nothing else writes. The proxy refuses any other method at the door, and `scripts/e2e-ops.ts`
 * proves that on a real server. This holds the source to the same thing, so another mutating route,
 * another write or a server action fails here before it is ever reached. The operator API under
 * `/ops/api/v1` (decision OV10) is held to it too: GET and HEAD only, each route opening with the
 * ledger row before it reads, each read service selecting only, and no table that holds anyone's
 * words granted to either of its login roles (R11's route rules, as a repository gate).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  neverGranted,
  opsGrants,
  opsRoleStatements,
} from "@db/services/observability/grants";

function filesUnder(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const consoleFiles = filesUnder("app/ops").filter(
  (path) => !path.includes("/_tests/")
);
const sourceOf = (path: string) => readFileSync(path, "utf8");
const apiRoutes = consoleFiles
  .filter(
    (path) => path.startsWith("app/ops/api/v1/") && path.endsWith("/route.ts")
  )
  .toSorted((left, right) => left.localeCompare(right));
const observabilityServices = readdirSync("db/services/observability")
  .filter((name) => name.endsWith(".ts"))
  .map((name) => `db/services/observability/${name}`);

/** The one route under `/ops` that changes the prompt registry (PRG117), and its four changes. */
const changeRoute = "app/ops/(console)/prompts/change/[...id]/route.ts";
const consoleChanges = [
  "activatePromptChange",
  "approvePromptChange",
  "proposePromptChange",
  "rollBackPromptChange",
];
/** The route that invites a lead on the landing site's list or takes one off (WLM35). */
const waitlistRoute = "app/ops/(console)/waitlist/change/route.ts";
const waitlistPage = "app/ops/(console)/waitlist/page.tsx";

/**
 * What a person or a model wrote, and the keys to it: no console file and no read service names
 * one, and neither of the API's login roles is granted one (review finding D3, widened).
 */
const held = [
  "conversationMessages",
  "conversationTurns",
  "auditEventDetails",
  "statutoryHolds",
  "erasureReceipts",
  "memoryDocuments",
  "readSubjectDetails",
  "openDetail",
  "browserTraces",
  "madeFiles",
  "monitors",
  "scheduledAgentJobs",
  "inviteNames",
  "channelProfiles",
  "portalSessions",
  "liveLocations",
  "presencePoints",
  "workflow.",
];
/** The tables behind the names above, where the API's grants could name them. */
const tableNames = {
  conversationMessages: "conversation_messages",
  conversationTurns: "conversation_turns",
  auditEventDetails: "audit_event_details",
  memoryDocuments: "memory_documents",
  browserTraces: "browser_traces",
  madeFiles: "made_files",
  monitors: "monitors",
  scheduledAgentJobs: "scheduled_agent_jobs",
  inviteNames: "invite_names",
  channelProfiles: "channel_profiles",
  portalSessions: "portal_sessions",
  liveLocations: "live_locations",
  presencePoints: "presence_points",
  "workflow.": "workflow.",
} as const;
const alphabetical = (left: string | undefined, right: string | undefined) =>
  (left ?? "").localeCompare(right ?? "");

describe("the operator console", () => {
  it("has found its own pages, so the rest of this means something", () => {
    expect(
      consoleFiles.filter((path) => path.endsWith("page.tsx")).length
      // The sign-up page's funnel (wave 7 leftover 13) is the fifteenth, the founders' dashboard
      // (BG2-OPS) the sixteenth, the prompt registry's list and artifact pages (PRG12, PRG14)
      // the seventeenth and eighteenth, feedback from the chat (FBK12) the nineteenth, and the
      // landing site's waitlist (WLM33) the twentieth, each opening with `openOperatorView` below.
    ).toBe(20);
  });

  it("has the route that signs someone in, the API's reads, the two change routes, and no other route", () => {
    expect(
      consoleFiles
        .filter((path) => /route\.tsx?$/u.test(path))
        .toSorted(alphabetical)
    ).toEqual(
      [
        ...apiRoutes,
        "app/ops/session/route.ts",
        // The dashboard's one script, static text that reads nothing (F43, OPS3-1).
        "app/ops/(console)/dashboard/live.js/route.ts",
        // A founder's changes to the prompt registry (PRG117), held below.
        changeRoute,
        // A founder's invite or removal of a waitlist lead (WLM35), held below.
        waitlistRoute,
      ].toSorted(alphabetical)
    );
    const live = sourceOf("app/ops/(console)/dashboard/live.js/route.ts");
    expect(
      [...live.matchAll(/export (?:async )?function (\w+)/gu)].map(
        ([, name]) => name
      )
    ).toEqual(["GET", "HEAD"]);
    expect([...live.matchAll(/^import .*$/gmu)].map(([line]) => line)).toEqual([
      'import { dashboardLiveSource } from "./_lib/live";',
    ]);
    expect(
      sourceOf("app/ops/(console)/dashboard/live.js/_lib/live.ts")
    ).not.toMatch(/^import /mu);
  });

  it("answers the API with GET and HEAD alone, each opening with the ledger row", () => {
    // Every route is counted, so a new one is seen here: the tester list, card and by-invite
    // (plan 3.8) brought it from 22 to 25, and the round's counters (BG2-OPS) to 26.
    expect(apiRoutes.length).toBe(26);
    const methods = apiRoutes.map((path) => ({
      path,
      exported: [
        ...sourceOf(path).matchAll(
          /export (?:async )?(?:function|const) (\w+)/gu
        ),
      ].map(([, name]) => name),
    }));
    expect(
      methods.filter(({ exported }) => exported.join(",") !== "GET,HEAD")
    ).toEqual([]);
    expect(
      apiRoutes.filter(
        (path) => !/\b(?:serve|openOperatorApiRead)\(/u.test(sourceOf(path))
      )
    ).toEqual([]);
    // The one runner every other route goes through: the row first, then the read.
    const serve = sourceOf("app/ops/api/v1/_lib/serve.ts");
    expect(serve.indexOf("await openOperatorApiRead(")).toBeGreaterThan(0);
    expect(serve.indexOf("await openOperatorApiRead(")).toBeLessThan(
      serve.indexOf("await readAs(")
    );
    const stream = sourceOf("app/ops/api/v1/stream/route.ts");
    expect(stream.indexOf("await openOperatorApiRead(")).toBeLessThan(
      stream.indexOf("new ReadableStream")
    );
  });

  it("selects only, in every read service the API calls", () => {
    expect(
      observabilityServices.filter((path) =>
        /\.(?:insert|update|delete)\(|sql\.raw\(/u.test(sourceOf(path))
      )
    ).toEqual([]);
    // The one count it writes is its own canary: a fixed name, a fixed label, a number.
    expect(sourceOf("db/services/observability/canary.ts")).toMatch(
      /name: "telemetry\.content_canary",\s*value: input\.count,\s*labels: \{ type: "api" \}/u
    );
  });

  it("grants its two login roles nothing that holds what anyone wrote, and the aggregate role no ref", () => {
    for (const grants of Object.values(opsGrants)) {
      expect(grants.filter((grant) => neverGranted.has(grant.table))).toEqual(
        []
      );
    }
    const refColumns: ReadonlySet<string> = new Set([
      "subject_ref",
      "person_ref",
      "identity_ref",
      "provider_response_id",
    ]);
    const holdingRefs: ReadonlySet<string> = new Set([
      "cost_ledger",
      "cost_spend_windows",
    ]);
    // Tables with a ref are granted column by column, and never the ref itself.
    expect(
      opsGrants.aggregate.filter(
        (grant) => grant.columns === undefined && holdingRefs.has(grant.table)
      )
    ).toEqual([]);
    expect(
      opsGrants.aggregate.flatMap((grant) =>
        (grant.columns ?? []).filter((column) => refColumns.has(column))
      )
    ).toEqual([]);
    expect(
      Object.values(tableNames).filter(
        (table) => !neverGranted.has(table) && !table.startsWith("workflow")
      )
    ).toEqual([]);
  });

  it("makes both roles with nothing but SELECT, starting from none, for the round's migration", () => {
    const statements = opsRoleStatements();
    const grants = statements.filter((statement) =>
      statement.startsWith("GRANT ")
    );
    expect(grants.length).toBe(
      opsGrants.aggregate.length + opsGrants.person.length + 2
    );
    expect(
      grants.filter(
        (statement) =>
          !/^GRANT (?:SELECT(?: \([a-z_", ]+\))? ON "[a-z_0-9]+"|USAGE ON SCHEMA public) TO "ops_(?:person_)?reader"$/u.test(
            statement
          )
      )
    ).toEqual([]);
    // Each role loses whatever it held first, and neither can make or become anything.
    expect(
      statements.filter((statement) => statement.startsWith("REVOKE ALL"))
    ).toHaveLength(2);
    expect(
      statements.filter((statement) => statement.includes("CREATE ROLE"))
    ).toEqual(
      statements.filter((statement) =>
        statement.includes("NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT")
      )
    );
  });

  it("puts the same content policy on every answer, pages and API alike", () => {
    const policy =
      "default-src 'self'; connect-src 'self'; frame-ancestors 'none'";
    expect(sourceOf("proxy.ts")).toContain(policy);
    expect(sourceOf("app/ops/api/v1/_lib/shape.ts")).toContain(policy);
  });

  it("signs in by POST, with no other method on that route", () => {
    const exported = [
      ...sourceOf("app/ops/session/route.ts").matchAll(
        /export (?:async )?function (\w+)/gu
      ),
    ].map(([, name]) => name);
    expect(exported).toEqual(["POST"]);
  });

  it("changes the prompt registry on one route, POST alone, behind the sitting, the founder and the form's token (PRG117)", () => {
    const route = sourceOf(changeRoute);
    expect(
      [...route.matchAll(/export (?:async )?(?:function|const) (\w+)/gu)].map(
        ([, name]) => name
      )
    ).toEqual(["POST"]);
    // Every check before any change: the console, the artifact, our own origin, the sitting and
    // the founder signed in to it, the form's token, the ledger's keys.
    const order = [
      "if (!operatorToken())",
      "promptSeeds.some(",
      "cameFromOurOwnPage(request, true)",
      "await readConsoleFounder(now)",
      "isFounderFormToken(",
      "ledgerKeyring()",
      "await changeOne(",
    ].map((step) => route.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order.toSorted((left, right) => left - right)).toEqual(order);
    // The founder's sign-in reads the operator's own cookie first: the shared token stays asked.
    const founder = sourceOf("app/ops/(console)/_lib/founder.ts");
    expect(founder.indexOf("readOperatorSession(")).toBeGreaterThan(0);
    expect(founder.indexOf("readOperatorSession(")).toBeLessThan(
      founder.indexOf("readFounderAccess(")
    );
    // Each change names the founder as its actor, by their console name.
    expect(route).toMatch(/actor: consoleActorOf\(founder\.founder\)/u);
    // And the proxy lets a POST through on that route, the waitlist's (WLM35) and signing in alone.
    expect(sourceOf("proxy.ts")).toMatch(
      /const changing =\s+pathname\.startsWith\("\/ops\/prompts\/change\/"\) \|\|\s+pathname === "\/ops\/waitlist\/change";/u
    );
  });

  it("invites, removes or blocks a lead, or blocks a domain, on one route, POST alone, behind the same checks in the same order (WLM35, WLA8, WLA9)", () => {
    const route = sourceOf(waitlistRoute);
    expect(
      [...route.matchAll(/export (?:async )?(?:function|const) (\w+)/gu)].map(
        ([, name]) => name
      )
    ).toEqual(["POST"]);
    const order = [
      "if (!operatorToken())",
      "cameFromOurOwnPage(request, true)",
      "await readConsoleFounder(now)",
      "await readFormPost(",
      "if (founder === undefined)",
      "isFounderFormToken(",
      "ledgerKeyring()",
      "await unblockWaitlistDomain(",
      "await blockWaitlistDomain(",
      "await leaveWaitlistLead(",
      "await blockWaitlistLead(",
      "await unblockWaitlistLead(",
      "await inviteWaitlistLead(",
    ].map((step) => route.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order.toSorted((left, right) => left - right)).toEqual(order);
    // The token is bound to the lead, or the domains together, and the change, from a closed list
    // of the waitlist's own.
    expect(route).toContain(
      "artifactId: ref === undefined ? domainsArtifact : `waitlist-lead/${ref}`"
    );
    expect(route).toContain('const domainsArtifact = "waitlist-domains"');
    expect(route).toMatch(/waitlistChanges\.find\(/u);
    // Each change names the founder as its actor, by their console name.
    expect(route).toMatch(/const by = consoleActorOf\(founder\.founder\)/u);
    expect(sourceOf("proxy.ts")).toContain(
      'pathname === "/ops/waitlist/change"'
    );
  });

  it("has no server action anywhere in it", () => {
    expect(
      consoleFiles.filter((path) => /["']use server["']/u.test(sourceOf(path)))
    ).toEqual([]);
  });

  it("writes to nothing but the ledger, the limit on signing in, the registry's four changes and the waitlist's six", () => {
    const writes = /\.(?:insert|update|delete)\(|\bdb\.execute\(/u;
    expect(consoleFiles.filter((path) => writes.test(sourceOf(path)))).toEqual(
      []
    );
    const imported = consoleFiles.flatMap((path) =>
      [...sourceOf(path).matchAll(/from "(@db[^"]*)"/gu)].map(
        ([, source]) => source
      )
    );
    const services = new Set(
      imported.filter((source) => source?.startsWith("@db/services/"))
    );
    const readServices = new Set(
      observabilityServices.map((path) => `@${path.replace(/\.ts$/u, "")}`)
    );
    expect(
      [...services]
        .filter((source) => source !== undefined && !readServices.has(source))
        .toSorted(alphabetical)
    ).toEqual([
      "@db/services/alerts",
      "@db/services/audit/ledger",
      // The waitlist page's count of every live place under the file's one ceiling (WLA4, WLA7),
      // held below to that read alone.
      "@db/services/beta",
      "@db/services/compliance",
      // Feedback from the chat's reads alone (FBK12): its writes stay in `@db/services/feedback`,
      // which the tool and the retention job import and no console file may.
      "@db/services/feedback-read",
      // The encryption secret, so the waitlist page masks an email and the route seals a code.
      "@db/services/installation-secrets",
      "@db/services/operator-console",
      "@db/services/portal-funnel",
      // A founder's four changes, the functions `pnpm ctl prompt` calls too (PRG118), on the one
      // route held above; the registry's writes themselves stay in `@db/services/registry`, which
      // no console file imports.
      "@db/services/registry-change",
      // The prompt registry's reads (PRG13).
      "@db/services/registry-read",
      "@db/services/request-windows",
      "@db/services/telemetry",
      // The landing site's list (WLM33, WLM35): the page's reads, and the route's invite and
      // removal, the functions the commands share; held below.
      "@db/services/waitlist-leads",
    ]);
    // The API's own read services are each held to selecting only, below.
    expect(
      [...services].filter((source) =>
        source?.startsWith("@db/services/observability/")
      ).length
    ).toBeGreaterThan(8);
  });

  it("counts the sign-up page's funnel from metrics, and writes nothing there either", () => {
    const service = sourceOf("db/services/portal-funnel.ts");
    expect(service).not.toMatch(
      /\.(?:insert|update|delete)\(|\bdb\.execute\(/u
    );
    // Points and rollups of closed names and counts, and no table that holds anyone's words.
    expect(service).not.toMatch(/conversation|subject_hash|subjectHash/u);
  });

  it("calls only what reads from the services that can also write", () => {
    const named = (service: string) =>
      consoleFiles.flatMap((path) =>
        // Every import line of the service, not the first alone, so a second line is read too.
        [
          ...sourceOf(path).matchAll(
            new RegExp(`import \\{([^}]*)\\} from "${service}"`, "gu")
          ),
        ].flatMap(([, names = ""]) =>
          names
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name !== "")
        )
      );
    expect(named("@db/services/compliance")).toEqual(["listIncidents"]);
    expect(
      [...new Set(named("@db/services/telemetry"))].toSorted(alphabetical)
    ).toEqual([
      "findTraceId",
      "metricSample",
      "readTraceTimeline",
      "sloHourBlocks",
    ]);
    expect(
      [...new Set(named("@db/services/audit/ledger"))].toSorted(alphabetical)
    ).toEqual(["appendAuditEvent", "listAuditEventsForTrace"]);
    // The alerts' own service writes too, for the job: the console only reads it.
    expect(
      [...new Set(named("@db/services/alerts"))].toSorted(alphabetical)
    ).toEqual([
      "alertEventCount",
      "alertHistory",
      "alertVerdictCounts",
      "firingAlerts",
    ]);
    // The registry's reads (PRG13), by name, so a write moved into that module is seen here too;
    // `servingChangesOf` counts an artifact's changes on record for the forms' label (PRG127).
    expect(
      [...new Set(named("@db/services/registry-read"))].toSorted(alphabetical)
    ).toEqual([
      "listPromptAudit",
      "promptSetUse",
      "readRegistryRows",
      "servingChangesOf",
    ]);
    // The registry's changes (PRG118): the four a founder's form makes and the refusal they throw,
    // imported by the change route alone. No kill, which stays a command.
    expect(
      [...new Set(named("@db/services/registry-change"))].toSorted(alphabetical)
    ).toEqual(
      ["PromptChangeRefused", ...consoleChanges].toSorted(alphabetical)
    );
    expect(
      consoleFiles.filter((path) =>
        /from "@db\/services\/registry-change"/u.test(sourceOf(path))
      )
    ).toEqual([changeRoute]);
    // The landing site's list: the page reads it, and only the change route invites or removes.
    // Every import line of the module, not the first alone (WLA35).
    const leadsOf = (path: string) =>
      [
        ...sourceOf(path).matchAll(
          /import \{([^}]*)\} from "@db\/services\/waitlist-leads"/gu
        ),
      ]
        .flatMap(([, names = ""]) => names.split(","))
        .map((name) => name.trim())
        .filter((name) => name !== "")
        .toSorted(alphabetical);
    // And no way in that names no function: the whole module, or a dynamic import.
    expect(
      consoleFiles.filter((path) =>
        /import \* as \w+ from "@db\/services\/waitlist-leads"|import\(\s*"@db\/services\/waitlist-leads"/u.test(
          sourceOf(path)
        )
      )
    ).toEqual([]);
    expect(leadsOf(waitlistPage)).toEqual(
      [
        "leadBlocked",
        "leadInviteState",
        "leadRef",
        "listBlockedDomains",
        "listKeptLeadBlocks",
        "listWaitlistLeads",
        "maskedLeadEmail",
      ].toSorted(alphabetical)
    );
    // The route's changes (WLA1, WLA8, WLA9), the functions `pnpm ctl beta waitlist` calls, and
    // the lead's own email read to block its domain from its row, never a domain the form carries.
    expect(leadsOf(waitlistRoute)).toEqual(
      [
        "blockWaitlistDomain",
        "blockWaitlistLead",
        "inviteWaitlistLead",
        "leadHashOfRef",
        "leaveWaitlistLead",
        "listWaitlistLeads",
        "openLeadEmail",
        "unblockWaitlistDomain",
        "unblockWaitlistLead",
      ].toSorted(alphabetical)
    );
    expect(named("@db/services/beta")).toEqual(["placesEverywhere"]);
    expect(
      consoleFiles
        .filter((path) =>
          /from "@db\/services\/waitlist-leads"/u.test(sourceOf(path))
        )
        .toSorted(alphabetical)
    ).toEqual([waitlistRoute, waitlistPage].toSorted(alphabetical));
    expect(named("@db/services/installation-secrets")).toEqual([
      "getInstallationSecrets",
      "getInstallationSecrets",
    ]);
  });

  it("reads feedback from the chat through a service that only selects, and never a mark (FBK12)", () => {
    const service = sourceOf("db/services/feedback-read.ts");
    expect(service).not.toMatch(
      /\.(?:insert|update|delete|execute|transaction)\(|sql\.raw\(/u
    );
    // The limits' marks are keyed hashes of chats and subjects: no page reads one beside a note.
    expect(service).not.toMatch(/feedbackMarks|feedback_marks/u);
    expect(
      consoleFiles.filter((path) =>
        /from "@db\/services\/feedback"/u.test(sourceOf(path))
      )
    ).toEqual([]);
  });

  it("reads the prompt registry through a service that only selects (PRG13)", () => {
    // `/ops/prompts` shows the registry through its reads; the writes themselves, recording a set
    // among them, are in a module the console never imports.
    const service = sourceOf("db/services/registry-read.ts");
    expect(service).not.toMatch(
      /\.(?:insert|update|delete|execute|transaction)\(|sql\.raw\(/u
    );
    expect(service).not.toMatch(/from "\.\/registry"/u);
    expect(
      consoleFiles.filter((path) =>
        /from "@db\/services\/registry"/u.test(sourceOf(path))
      )
    ).toEqual([]);
  });

  it("changes the registry only through the writes it names, each with its audit and ledger row (PRG118)", () => {
    // The shared changes check, then call `./registry`; they write nothing themselves.
    const changes = sourceOf("db/services/registry-change.ts");
    expect(changes).not.toMatch(
      /\.(?:insert|update|delete|execute|transaction)\(|sql\.raw\(/u
    );
    expect(
      [
        ...changes.matchAll(/^export (?:async )?(?:function|class) (\w+)/gmu),
      ].map(([, name]) => name)
    ).toEqual([
      "PromptChangeRefused",
      "seedOf",
      "proposePromptChange",
      "approvePromptChange",
      "activatePromptChange",
      "rollBackPromptChange",
      "killPromptChange",
    ]);
    // What they call: the three writes, each its own transaction with its audit row and its
    // ledger row; the version set's record is the composition's, not a change's.
    const called = /import \{([^}]*)\} from "\.\/registry";/u.exec(changes);
    expect(
      (called?.[1] ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "")
        .toSorted(alphabetical)
    ).toEqual(
      [
        "approvePromptVersion",
        "PromptServingMoved",
        "proposePromptVersion",
        "setPromptActive",
      ].toSorted(alphabetical)
    );
    const writes = sourceOf("db/services/registry.ts");
    for (const write of [
      "proposePromptVersion",
      "approvePromptVersion",
      "setPromptActive",
    ]) {
      const body = writes.slice(
        writes.indexOf(`export async function ${write}`)
      );
      const end = body.indexOf("\nexport ", 1);
      expect(body.slice(0, end === -1 ? undefined : end)).toMatch(
        /await audited\(transaction, who,/u
      );
    }
    expect(writes).toMatch(/await appendAuditEvent\(\s*transaction,/u);
  });

  it("reads nothing that holds what a person or a model wrote", () => {
    const service = sourceOf("db/services/operator-console.ts");
    expect(service).not.toMatch(/\.(?:insert|update|delete)\(/u);
    expect(held.filter((table) => service.includes(table))).toEqual([]);
    expect(
      consoleFiles.filter((path) =>
        held.some((table) => sourceOf(path).includes(table))
      )
    ).toEqual([]);
    // Nor do the API's own read services, or the alerts' service it calls.
    expect(
      [...observabilityServices, "db/services/alerts.ts"]
        // The grants name them in order to keep them out.
        .filter((path) => path !== "db/services/observability/grants.ts")
        .filter((path) => held.some((table) => sourceOf(path).includes(table)))
    ).toEqual([]);
  });

  it("selects nothing about who a rights request came from", () => {
    const service = sourceOf("db/services/operator-console.ts");
    const select = service.slice(service.indexOf("listRightsRequests"));
    for (const column of [
      "subjectHash",
      "userId",
      "workspaceId",
      "providerConversationId",
      "deliveryHint",
    ]) {
      expect(select).not.toContain(column);
    }
  });

  it("starts every page by recording the view", () => {
    const pages = consoleFiles.filter(
      (path) => path.endsWith("page.tsx") && path.includes("(console)")
    );
    // The founders' dashboard (BG2-OPS) is the fifteenth, `/ops/prompts` and `/ops/prompts/<id>`
    // (PRG12, PRG14) the sixteenth and seventeenth, `/ops/feedback` (FBK12) the eighteenth, and
    // `/ops/waitlist` (WLM33) the nineteenth.
    expect(pages.length).toBe(19);
    expect(
      pages.filter((path) => !/await openOperatorView\(/u.test(sourceOf(path)))
    ).toEqual([]);
  });

  it("does not prefetch a page, because rendering one writes a row", () => {
    const links = consoleFiles.flatMap((path) =>
      [...sourceOf(path).matchAll(/<Link\b[^>]*>/gu)].map(([link]) => link)
    );
    expect(links.length).toBeGreaterThan(5);
    expect(links.filter((link) => !link.includes("prefetch={false}"))).toEqual(
      []
    );
  });
});
