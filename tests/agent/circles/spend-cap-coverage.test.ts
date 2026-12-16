/**
 * The circle cap's second yes on every tool that spends (the founders' answer F4, finding 223,
 * C3F4). "Your spends over {{cap}} wait for {{other}}'s tap" (`core/circles/copy.ts`) is a promise
 * about every way money moves, so:
 * - every tool the tools table gives both a payee and an amount, and `manage_trip`, which pays a
 *   held trip, calls the cap in its own `execute` (or a function of its own file that `execute`
 *   calls), checked per tool and never per file; or it is in a short map with its reason, so a new
 *   tool that spends fails here until it chooses;
 * - over a cap two people agreed, `order_place`, `pay_under_mandate` and `manage_trip`'s pay_hold
 *   ask the other person in their own chat, and place, pay and charge nothing, on real SQL with the
 *   real cap; the channel, the proactive gate and the desks are stood in for at their boundaries.
 * Made-up people only; nothing reaches a store, a rail or a partner.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { circleLinks, circleScopeRows } from "@db/schema/circles";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";
import { toolContextFor } from "../../helpers/tool-context";

// What spends but is not capped, each with its reason. Anything else that spends calls the cap.
const notCapped = {
  set_payment_mandate:
    "sets a permission; each payment under it is pay_under_mandate, which is capped",
  order_cancel: "money comes back",
  // The money desk's two (agent/tools/money.ts), which the plan's list did not name: nothing here
  // moves money (MO1). A bill's [Pay] tap is the spend, and it holds the cap (agent/lib/money/taps.ts).
  "money-note":
    "keeps a note of a payment from their own words; nothing is paid",
  "invoice-make":
    "makes an invoice for money owed to them; nothing is paid out",
  // Not a tool: a booking's no-show or late-cancel fee named in its yes (F5).
  no_show_fee:
    "charged only if they do not come; named in the booking's question by the founders' answer F5",
} as const satisfies Readonly<Record<string, string>>;

/** The calls that hold a spend over the cap. */
const capCalls = new Set(["secondYesFor", "secondYesForPress", "spendStops"]);

// Reading the tools ------------------------------------------------------------------------------

/** Every tool the table gives both a payee and an amount slot, and manage_trip, which pays a hold. */
function spendingTools() {
  const named = Object.entries(controlPlane.tools).flatMap(([name, entry]) => {
    const slots = Object.values(entry.slots ?? {});
    return slots.includes("payee") && slots.includes("amount") ? [name] : [];
  });
  return [...new Set([...named, "manage_trip"])].toSorted();
}

function agentFiles(folder: string): readonly string[] {
  return readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) return agentFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

const isDefinition = (node: ts.Expression | undefined) =>
  node !== undefined &&
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  (node.expression.text === "defineTool" ||
    node.expression.text === "registeredTool" ||
    node.expression.text === "defineDynamic");

/** What one file holds: its tool definitions and its own functions, by name, and who is named what. */
function readFile(path: string) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  const definitions = new Map<string, ts.CallExpression>();
  const functions = new Map<string, ts.Node>();
  const registered = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.initializer && isDefinition(node.initializer)) {
        // SAFETY: `isDefinition` checked it is a call.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Narrowed just above.
        definitions.set(node.name.text, node.initializer as ts.CallExpression);
      } else if (
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))
      ) {
        functions.set(node.name.text, node.initializer);
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      functions.set(node.name.text, node);
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) {
      const key = keyOf(node.name);
      if (key !== undefined) registered.set(key, node.initializer.text);
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      registered.set(node.name.text, node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { path, definitions, functions, registered };
}

const keyOf = (name: ts.PropertyName) =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

/** The `execute` of a tool's own definition: after its artifact id, for one the registry words. */
function executeOf(definition: ts.CallExpression) {
  const registered =
    ts.isIdentifier(definition.expression) &&
    definition.expression.text === "registeredTool";
  const options = definition.arguments[registered ? 1 : 0];
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  return options.properties.find(
    (property) =>
      (ts.isMethodDeclaration(property) || ts.isPropertyAssignment(property)) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "execute"
  );
}

/** Whether this code, or a function of its own file it calls, calls the cap. */
function callsTheCap(
  node: ts.Node,
  functions: ReadonlyMap<string, ts.Node>,
  seen = new Set<string>()
): boolean {
  let found = false;
  const visit = (each: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(each) && ts.isIdentifier(each.expression)) {
      const called = each.expression.text;
      if (capCalls.has(called)) {
        found = true;
        return;
      }
      const own = functions.get(called);
      if (own !== undefined && !seen.has(called)) {
        seen.add(called);
        if (callsTheCap(own, functions, seen)) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(each, visit);
  };
  visit(node);
  return found;
}

/** Where each spending tool is defined, and whether its own `execute` calls the cap. */
function capCoverage() {
  const files = agentFiles("agent").map((path) => readFile(path));
  return spendingTools().map((tool) => {
    const where = files.flatMap((file) => {
      const variable = file.registered.get(tool);
      const definition =
        variable === undefined ? undefined : file.definitions.get(variable);
      return definition === undefined ? [] : [{ file, definition }];
    });
    const capped = where.some(({ file, definition }) => {
      const execute = executeOf(definition);
      return execute !== undefined && callsTheCap(execute, file.functions);
    });
    return {
      tool,
      files: where.map(({ file }) => file.path),
      capped,
    };
  });
}

describe("every tool that spends holds the circle cap (F4)", () => {
  it("names every tool with a payee and an amount, and manage_trip", () => {
    const tools = spendingTools();
    for (const tool of [
      "order_place",
      "pay_under_mandate",
      "manage_trip",
      "buy",
      "buy_tickets",
      "manage_table",
      "book_appointment",
      "cancel_appointment",
      "change_appointment",
    ]) {
      expect(tools).toContain(tool);
    }
  });

  it("finds each one's own definition", () => {
    const unfound = capCoverage().filter(({ files }) => files.length === 0);
    expect(unfound.map(({ tool }) => tool)).toEqual([]);
  });

  it("calls the cap in each one's own execute, or names why not", () => {
    const uncapped = capCoverage().filter(
      ({ tool, capped }) => !capped && !Object.hasOwn(notCapped, tool)
    );
    expect(
      uncapped.map(
        ({ tool, files }) =>
          `${tool} (${files.join(", ")}) never calls secondYesFor, secondYesForPress or spendStops in its own execute`
      )
    ).toEqual([]);
  });

  it("keeps no reason for a tool that does call the cap", () => {
    const both = capCoverage().filter(
      ({ tool, capped }) => capped && Object.hasOwn(notCapped, tool)
    );
    expect(both.map(({ tool }) => tool)).toEqual([]);
  });
});

// Over the cap, on real SQL ----------------------------------------------------------------------

interface Reached {
  readonly conversationId: string;
  readonly key: string;
  readonly text: string;
}
interface Seen {
  reached: Reached[];
  /** Every desk, store or rail that heard of a spend. */
  moved: string[];
}
const out = vi.hoisted((): Seen => ({ reached: [], moved: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }), latest: { plane } },
      ledger: { record: async () => undefined, require: async () => undefined },
    },
    paymentDeskFor: async () => ({
      // Inside a mandate, as the desk would pay it at once without the cap.
      assess: async () => ({ kind: "inside" }),
      pay: async () => {
        out.moved.push("payment desk");
        return { kind: "off", text: "off" };
      },
      payWithYes: async () => {
        out.moved.push("payment desk");
        return { kind: "off", text: "off" };
      },
    }),
    travelBookingsBook: async () => ({
      get: async () => ({
        supplier: "Akasa Air",
        title: "Mumbai to Goa, QP 1412",
      }),
    }),
  };
});
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: async (input: Reached) => {
    out.reached.push(input);
    return { outcome: "sent" };
  },
  mayWorkFor: async () => ({ action: "send" }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  traceMetric: () => undefined,
  currentTrace: () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => {
    out.moved.push("a desk was built");
    return {
      stack: {},
      ctl: () => ({ market: "in", signal: AbortSignal.timeout(5000) }),
      routing: { market: "in" },
    };
  },
}));
vi.mock("@agent/lib/travel/trips", async (original) => ({
  ...(await original<object>()),
  travelTurn: async (context: { readonly callId: string }) => ({
    desk: {
      payHold: async () => {
        out.moved.push("travel desk");
        return { ok: false, refusal: "partner_off" };
      },
      change: async () => {
        out.moved.push("travel desk");
        return { ok: false, refusal: "partner_off" };
      },
    },
    store: {
      // A change whose new fare costs more, paid from balance where that is on (C3V21).
      ask: async () =>
        context.callId.startsWith("change")
          ? {
              kind: "change",
              ask: {
                bookingId: "trv_held_1",
                quote: {
                  fee: { amountMinor: 0, currency: "INR" },
                  difference: { amountMinor: 2_499_900, currency: "INR" },
                  total: { amountMinor: 2_499_900, currency: "INR" },
                },
                approval: {
                  kind: "change",
                  question:
                    "Change Mumbai to Goa, QP 1412, for ₹24,999.00 more?",
                  subject: `change:${context.callId}`,
                  amount: { amountMinor: 2_499_900, currency: "INR" },
                  expiresAt: "2099-01-01T00:00:00Z",
                },
              },
            }
          : {
              kind: "pay_hold",
              ask: {
                bookingId: "trv_held_1",
                approval: {
                  kind: "pay_hold",
                  question:
                    "Pay ₹24,999.00 now to keep Mumbai to Goa, QP 1412 (ABC123)?",
                  subject: `pay-hold:${context.callId}`,
                  amount: { amountMinor: 2_499_900, currency: "INR" },
                  expiresAt: "2099-01-01T00:00:00Z",
                },
              },
            },
    },
    ctl: { market: "in", signal: AbortSignal.timeout(5000) },
    market: "in",
    ownerRef: "unused",
    conversationId: "unused",
    owner: () => undefined,
  }),
}));

const client = new PGlite();
const database = drizzle(client);
const { messagingAuth } = await import("@agent/lib/messaging/attributes");
const { orderPlace } = await import("@agent/lib/orders/tools");
const { payUnderMandate } = await import("@agent/tools/pay_mandates");
const { manageTrip } = await import("@agent/tools/travel_desk");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.reached = [];
  out.moved = [];
});

let count = 0;

async function someone() {
  count += 1;
  const externalId = String(93_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    timezone: "Asia/Kolkata",
    timezoneSource: "stated",
    method: "channel_sender",
    syntheticEmail: `cap-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  return { externalId, userId: identity.userId, conversationId };
}

/** Dev and Meera, who agreed that Dev's spends over ₹20,000.00 wait for Meera's tap. */
async function aCappedPair() {
  const dev = await someone();
  const meera = await someone();
  const [link] = await database
    .insert(circleLinks)
    .values({
      pairKey: [dev.userId, meera.userId].toSorted().join(":"),
      aUserId: dev.userId,
      bUserId: meera.userId,
      aCallsB: "Meera",
      bCallsA: "Dev",
      relation: "partner",
    })
    .returning();
  if (!link) throw new Error("No link.");
  const now = new Date();
  await database.insert(circleScopeRows).values({
    linkId: link.id,
    scope: "spend_approval",
    subjectUserId: dev.userId,
    viewerUserId: meera.userId,
    subjectYesAt: now,
    viewerYesAt: now,
    capMinor: 2_000_000,
    currency: "INR",
  });
  const auth = messagingAuth({
    userId: dev.userId,
    channel: "telegram",
    conversationId: dev.conversationId,
    conversation: { channel: "telegram", conversationId: dev.externalId },
    market: "in",
    route: "chat",
    turnKey: `turn-cap-${String(count)}`,
    inboundId: 1n,
    subjectHash: "abcdefabcdefabcd",
  });
  return {
    dev,
    meera,
    context: (callId: string) =>
      toolContextFor({ auth: { current: auth, initiator: auth }, callId }),
  };
}

const waitsForMeera: unknown = expect.stringContaining("waits for Meera's tap");

describe("over a cap two people agreed (F4)", () => {
  it("order_place asks the other person and places nothing", async () => {
    const { meera, context } = await aCappedPair();
    const result = await orderPlace.execute(
      {
        order_id: "order-1",
        store: "Spice Route",
        items: ["1 × Thali for 20"],
        total_minor: 2_499_900,
        currency: "INR",
        check: "a1b2c3",
      },
      context("place-1")
    );
    expect(result).toMatchObject({ done: "not_done", say: waitsForMeera });
    expect(out.moved).toEqual([]);
    expect(out.reached.at(-1)).toMatchObject({
      conversationId: meera.conversationId,
      text: "Dev wants to spend ₹24,999.00 at Spice Route: 1 × Thali for 20. It's over the ₹20,000.00 you both agreed, so it waits for your tap.",
    });
  });

  it("pay_under_mandate asks the other person and pays nothing, even inside a mandate", async () => {
    const { meera, context } = await aCappedPair();
    const result = await payUnderMandate.execute(
      {
        payee_id: "ravi@okbank",
        payee_name: "Ravi Plumbing",
        amount_minor: 2_499_900,
        currency: "INR",
        purpose: "the tap repair",
        request_id: "pay-cap-1",
      },
      context("pay-1")
    );
    expect(result).toMatchObject({ done: false, say: waitsForMeera });
    expect(out.moved.filter((each) => each === "payment desk")).toEqual([]);
    expect(out.reached.at(-1)).toMatchObject({
      conversationId: meera.conversationId,
      text: "Dev wants to spend ₹24,999.00 at Ravi Plumbing: the tap repair. It's over the ₹20,000.00 you both agreed, so it waits for your tap.",
    });
  });

  it("manage_trip's pay_hold asks the other person and pays nothing", async () => {
    const { meera, context } = await aCappedPair();
    const result = await manageTrip.execute(
      { action: "pay_hold", booking: "trv_held_1" },
      context("hold-1")
    );
    expect(result).toMatchObject({ done: false, say: waitsForMeera });
    expect(out.moved.filter((each) => each === "travel desk")).toEqual([]);
    expect(out.reached.at(-1)).toMatchObject({
      conversationId: meera.conversationId,
      text: "Dev wants to spend ₹24,999.00 at Akasa Air: Mumbai to Goa, QP 1412. It's over the ₹20,000.00 you both agreed, so it waits for your tap.",
    });
  });

  // C3V21 (cold verifier c2): a change whose new fare costs more pays the difference; over the
  // cap it waits for the other person's tap too, and the airline is not asked.
  it("manage_trip's change that costs more asks the other person and pays nothing", async () => {
    const { context } = await aCappedPair();
    const result = await manageTrip.execute(
      { action: "change", booking: "trv_held_1" },
      context("change-1")
    );
    expect(result).toMatchObject({ done: false, say: waitsForMeera });
    expect(out.moved.filter((each) => each === "travel desk")).toEqual([]);
  });

  it("lets a spend under the cap through to the desk", async () => {
    const { context } = await aCappedPair();
    await payUnderMandate.execute(
      {
        payee_id: "ravi@okbank",
        payee_name: "Ravi Plumbing",
        amount_minor: 150_000,
        currency: "INR",
        purpose: "the tap repair",
        request_id: "pay-cap-2",
      },
      context("pay-2")
    );
    expect(out.moved).toContain("payment desk");
    expect(out.reached).toEqual([]);
  });
});
