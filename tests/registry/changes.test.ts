/**
 * The prompt registry's changes as both doors make them (the registry design's D1, step 2; decisions
 * PRG118 to PRG120 and PRG127), on real SQL: `db/services/registry-change.ts` holds each change to
 * the rules `pnpm ctl prompt` held it to, writes it with its audit row and its ledger row naming the
 * actor, keeps the two-person rule between a founder's console name and a command's, and refuses an
 * activation or a roll back drawn before what serves moved, a kill lifted and made again included.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promptSeedFiles } from "@config/prompts/manifest";
import { promptSeeds } from "@config/prompts/seeds";
import { servingStateOf } from "@core/control-plane/registry/digest";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import { buildSnapshot } from "@core/control-plane/registry/snapshot";
import { consoleActorOf } from "@core/control-plane/registry/types";
import { auditEvents } from "@db/schema/audit";
import {
  promptActive,
  promptApprovals,
  promptAudit,
  promptVersions,
} from "@db/schema/registry";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  activatePromptChange,
  approvePromptChange,
  killPromptChange,
  PromptChangeRefused,
  proposePromptChange,
  rollBackPromptChange,
} from "@db/services/registry-change";
import { readRegistryRows, servingChangesOf } from "@db/services/registry-read";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-26T12:00:00Z");
const keys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);
const { keyring } = readAuditKeyring((name) => keys.get(name), true);

const tunable = "question/signs-as-them";
const behaviour = "question/design.overlap";
const yash = consoleActorOf("0123456789abcdef");
const dhruv = consoleActorOf("fedcba9876543210");

const fileOf = (id: string) => {
  const text = promptSeedFiles.find((file) => file.path === `${id}.md`)?.text;
  if (text === undefined) throw new Error(`${id} has no seed file.`);
  return text;
};
const clearer = fileOf(tunable).replace(
  "Is the letter or message in `draft` one that the person in `person_asked` will sign and send under their own name?",
  "Will the person in `person_asked` sign the letter or message in `draft` and send it under their own name?"
);
const plainer = fileOf(behaviour).replace(
  "so that it is hard to read?",
  "so that it is difficult to read?"
);

const who = (actor: string) => ({
  actor,
  reason: "A clearer question",
  keyring,
  now: () => now,
});

async function snapshot() {
  return buildSnapshot({
    seeds: promptSeeds,
    rows: await readRegistryRows(database),
    kills: registryKillsOf(undefined),
  });
}

/**
 * A page as `/ops/prompts/<id>` draws it: the changes on record, then what serves, and the label
 * its forms carry (PRG120, PRG127).
 */
async function drawnPage() {
  const changes = await servingChangesOf(database, tunable);
  const drawn = await snapshot();
  return { drawn, seen: servingStateOf(drawn.rows.active, tunable, changes) };
}

/** What serves, scope by scope, as the label reads each row: who, why and when left out. */
function servingOf(drawn: Awaited<ReturnType<typeof snapshot>>) {
  return drawn.rows.active.map(({ scope, mode, version, killed }) => ({
    scope,
    mode,
    version,
    killed,
  }));
}

async function refusal(work: Promise<unknown>) {
  const caught = await work.then(
    () => undefined,
    (cause: unknown) => cause
  );
  if (!(caught instanceof PromptChangeRefused)) {
    throw new Error("The change should have been refused by the rules.");
  }
  return caught.message;
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(promptActive);
  await database.delete(promptApprovals);
  await database.delete(promptVersions);
  await database.delete(promptAudit);
});

afterAll(async () => {
  await client.close();
});

describe("a founder's change on the console", () => {
  it("is the command's change, named for the founder on the audit row and the ledger", async () => {
    const made = await proposePromptChange(database, who(yash), {
      snapshot: await snapshot(),
      id: tunable,
      text: clearer,
    });
    expect(made).toMatchObject({ id: tunable, version: 2, class: "tunable" });
    await approvePromptChange(database, who(yash), {
      snapshot: await snapshot(),
      id: tunable,
      version: 2,
      solo: false,
    });
    const drawn = await drawnPage();
    await activatePromptChange(database, who(yash), {
      snapshot: drawn.drawn,
      id: tunable,
      version: 2,
      scope: "population:founder",
      seen: drawn.seen,
    });
    const after = await drawnPage();
    expect(
      after.drawn.view({ population: "founder" }).artifact(tunable)
    ).toMatchObject({ version: 2, status: "active" });
    await rollBackPromptChange(database, who(yash), {
      snapshot: after.drawn,
      id: tunable,
      to: undefined,
      scope: "population:founder",
      seen: after.seen,
    });
    expect(
      (await snapshot()).view({ population: "founder" }).artifact(tunable)
        .status
    ).toBe("seed");

    const audit = await database
      .select()
      .from(promptAudit)
      .where(eq(promptAudit.artifactId, tunable));
    expect(
      audit
        .map((row) => `${row.action} ${row.actor}`)
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual([
      `activated ${yash}`,
      `approved ${yash}`,
      `proposed ${yash}`,
      `rolled_back ${yash}`,
    ]);
    const ledger = await database
      .select({ type: auditEvents.type, actorRef: auditEvents.actorRef })
      .from(auditEvents)
      .where(like(auditEvents.type, "registry.%"));
    expect(ledger.map((row) => row.type)).toEqual(
      expect.arrayContaining([
        "registry.proposed",
        "registry.approved",
        "registry.activated",
        "registry.rolled_back",
      ])
    );
    // The founder is on every row, as a keyed reference and never their console name.
    expect(ledger.every((row) => row.actorRef !== null)).toBe(true);
    expect(JSON.stringify(ledger)).not.toContain(yash);
  });

  it("refuses a proposal the rules refuse, writing nothing", async () => {
    const moved = fileOf(tunable).replace('"value": 0.7', '"value": 0.5');
    expect(
      await refusal(
        proposePromptChange(database, who(yash), {
          snapshot: await snapshot(),
          id: tunable,
          text: moved,
        })
      )
    ).toContain("the registry design's D9");
    expect(
      await refusal(
        proposePromptChange(database, who(yash), {
          snapshot: await snapshot(),
          id: tunable,
          text: plainer,
        })
      )
    ).toContain(`The file is for ${behaviour}, not ${tunable}.`);
    expect(await database.select().from(promptVersions)).toHaveLength(0);
  });

  it("takes no change with no reason, and names none it cannot write", async () => {
    const refused = await proposePromptChange(
      database,
      { ...who(yash), reason: " " },
      { snapshot: await snapshot(), id: tunable, text: clearer }
    ).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(refused).toBeInstanceOf(PromptChangeRefused);
    expect(refused).toMatchObject({ usage: true });
    expect(
      await refusal(
        proposePromptChange(undefined, who(yash), {
          snapshot: await snapshot(),
          id: tunable,
          text: clearer,
        })
      )
    ).toContain("No database is configured");
    expect(await database.select().from(promptVersions)).toHaveLength(0);
  });
});

// PRG119: the two-person rule, with a founder's console name as their identity.
describe("the two-person rule", () => {
  async function proposedBy(actor: string) {
    return proposePromptChange(database, who(actor), {
      snapshot: await snapshot(),
      id: behaviour,
      text: plainer,
    });
  }

  it("takes the other founder's approval, and the proposer's own only alone, with a reason", async () => {
    const { version } = await proposedBy(yash);
    expect(
      await refusal(
        approvePromptChange(database, who(yash), {
          snapshot: await snapshot(),
          id: behaviour,
          version,
          solo: false,
        })
      )
    ).toContain("the other founder's approval");
    await approvePromptChange(database, who(dhruv), {
      snapshot: await snapshot(),
      id: behaviour,
      version,
      solo: false,
    });
    expect((await snapshot()).servable(behaviour, version)).toBe(true);
  });

  it("lets the proposer approve alone, and nobody else claim to", async () => {
    const { version } = await proposedBy(yash);
    expect(
      await refusal(
        approvePromptChange(database, who(dhruv), {
          snapshot: await snapshot(),
          id: behaviour,
          version,
          solo: true,
        })
      )
    ).toContain("approving alone (--solo) is for the founder who proposed it");
    await approvePromptChange(database, who(yash), {
      snapshot: await snapshot(),
      id: behaviour,
      version,
      solo: true,
    });
    expect((await snapshot()).servable(behaviour, version)).toBe(true);
    const [approval] = await database.select().from(promptApprovals);
    expect(approval).toMatchObject({ approvedBy: yash, solo: true });
  });

  it("counts a command's name and a console name as nobody's other founder", async () => {
    const { version } = await proposedBy("yash");
    expect(
      await refusal(
        approvePromptChange(database, who(dhruv), {
          snapshot: await snapshot(),
          id: behaviour,
          version,
          solo: false,
        })
      )
    ).toContain("approve it where it was proposed");
    expect(await database.select().from(promptApprovals)).toHaveLength(0);
    const fromConsole = await proposedBy(dhruv);
    expect(
      await refusal(
        approvePromptChange(database, who("yash"), {
          snapshot: await snapshot(),
          id: behaviour,
          version: fromConsole.version,
          solo: false,
        })
      )
    ).toContain("approve it where it was proposed");
  });
});

// PRG120 and PRG127: a form drawn before what serves moved changes nothing, even where the rows
// have come back to what the page saw.
describe("an activation or a roll back from a page drawn before a change", () => {
  async function approvedVersion() {
    const { version } = await proposePromptChange(database, who(yash), {
      snapshot: await snapshot(),
      id: tunable,
      text: clearer,
    });
    await approvePromptChange(database, who(yash), {
      snapshot: await snapshot(),
      id: tunable,
      version,
      solo: false,
    });
    return version;
  }

  it("cannot lift a kill made after the page was drawn", async () => {
    const version = await approvedVersion();
    const { drawn, seen } = await drawnPage();
    await killPromptChange(database, who("dhruv"), {
      snapshot: await snapshot(),
      id: tunable,
    });
    expect(
      await refusal(
        activatePromptChange(database, who(yash), {
          snapshot: drawn,
          id: tunable,
          version,
          scope: "all",
          seen,
        })
      )
    ).toContain("changed after this page was drawn");
    expect(
      await refusal(
        rollBackPromptChange(database, who(yash), {
          snapshot: drawn,
          id: tunable,
          to: undefined,
          scope: "all",
          seen,
        })
      )
    ).toContain("changed after this page was drawn");
    expect((await snapshot()).view().artifact(tunable).status).toBe("killed");
    const actions = await database
      .select({ action: promptAudit.action })
      .from(promptAudit);
    expect(actions.map((row) => row.action).toSorted()).toEqual([
      "approved",
      "killed",
      "proposed",
    ]);
  });

  it("cannot lift a kill made again after the page was drawn, though what serves reads as it did then", async () => {
    const version = await approvedVersion();
    await killPromptChange(database, who("dhruv"), {
      snapshot: await snapshot(),
      id: tunable,
    });
    // A founder's page, drawn while it is killed.
    const page = await drawnPage();
    expect(page.drawn.view().artifact(tunable).status).toBe("killed");
    // The other founder lifts it from a fresh page, then kills it again.
    const fresh = await drawnPage();
    await activatePromptChange(database, who(dhruv), {
      snapshot: fresh.drawn,
      id: tunable,
      version,
      scope: "all",
      seen: fresh.seen,
    });
    await killPromptChange(database, who("dhruv"), {
      snapshot: await snapshot(),
      id: tunable,
    });
    // Each scope's row is as it was when the page was drawn: only the changes on record differ.
    expect(servingOf(await snapshot())).toEqual(servingOf(page.drawn));
    expect(
      await refusal(
        activatePromptChange(database, who(yash), {
          snapshot: await snapshot(),
          id: tunable,
          version,
          scope: "all",
          seen: page.seen,
        })
      )
    ).toContain("changed after this page was drawn");
    expect(
      await refusal(
        rollBackPromptChange(database, who(yash), {
          snapshot: await snapshot(),
          id: tunable,
          to: undefined,
          scope: "all",
          seen: page.seen,
        })
      )
    ).toContain("changed after this page was drawn");
    expect((await snapshot()).view().artifact(tunable).status).toBe("killed");
    // A page drawn after the second kill may lift it.
    const later = await drawnPage();
    await activatePromptChange(database, who(yash), {
      snapshot: later.drawn,
      id: tunable,
      version,
      scope: "all",
      seen: later.seen,
    });
    expect((await snapshot()).view().artifact(tunable).status).toBe("active");
  });

  it("goes ahead when nothing moved, and a command that sends no label as it always did", async () => {
    const version = await approvedVersion();
    const { drawn, seen } = await drawnPage();
    await activatePromptChange(database, who(yash), {
      snapshot: drawn,
      id: tunable,
      version,
      scope: "all",
      seen,
    });
    await rollBackPromptChange(database, who("dhruv"), {
      snapshot: await snapshot(),
      id: tunable,
      to: undefined,
      scope: "all",
    });
    expect((await snapshot()).view().artifact(tunable).status).toBe("seed");
  });
});
