/**
 * The page a status mail's leave link opens (decision MS7). It tells a person they are off the list
 * only when they are: a read that failed says to try again, and a link that is not ours says it has
 * run out, never "Done" (cold audit 257, a "leaving a list" promise).
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { statusSubscribers } from "@db/schema/status";
import { leaveToken } from "@db/services/status";

const pglite = new PGlite();
const database = drizzle(pglite);
interface State {
  secretsDown: boolean;
  key: string;
  previous: string | undefined;
}
const state = vi.hoisted((): State => ({
  secretsDown: false,
  key: "",
  previous: undefined,
}));
vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    state.secretsDown
      ? Promise.reject(new Error("The secrets cannot be read."))
      : Promise.resolve({
          secretEncryptionKey: state.key,
          previousSecretEncryptionKey: state.previous,
        }),
}));

const { default: LeaveStatusPage } = await import("../page");
const results = controlPlane.copy.statusPage.results;
const said = (text: string) =>
  fillName(controlPlane, text).replaceAll("'", "&#x27;");

const render = async (token: string) =>
  renderToStaticMarkup(
    await LeaveStatusPage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve({}),
    })
  );

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});
afterAll(async () => {
  await pglite.close();
});
beforeEach(() => {
  state.secretsDown = false;
  state.key = "k".repeat(32);
  state.previous = undefined;
});

describe("the status mail's leave page", () => {
  it("says to try again when it cannot read, never that they are off the list", async () => {
    state.secretsDown = true;
    const page = await render(leaveToken(randomUUID(), state.key));
    expect(page).toContain(said(results.busy));
    expect(page).not.toContain(said(results.left));
  });

  it("says a link that is not ours has run out, not that they are off the list", async () => {
    const page = await render(`${randomUUID()}.not-our-mac`);
    expect(page).toContain(said(results.gone));
    expect(page).not.toContain(said(results.left));
  });

  it("says they are off the list when the link is ours and nobody is on it", async () => {
    const page = await render(leaveToken(randomUUID(), state.key));
    expect(page).toContain(said(results.left));
  });

  it("shows the one button while they are still on the list", async () => {
    const id = randomUUID();
    await database.insert(statusSubscribers).values({
      id,
      list: "updates",
      emailHash: "e".repeat(64),
      sealedEmail: "sealed",
      consentWording: "0123456789abcdef",
      createdAt: new Date(),
    });
    const page = await render(leaveToken(id, state.key));
    expect(page).toContain('method="post"');
    expect(page).not.toContain(said(results.left));
  });

  it("still takes them off with a link mailed before the key was rotated (cold audit 152)", async () => {
    const id = randomUUID();
    await database.insert(statusSubscribers).values({
      id,
      list: "updates",
      emailHash: "f".repeat(64),
      sealedEmail: "sealed",
      consentWording: "0123456789abcdef",
      createdAt: new Date(),
    });
    const mailed = leaveToken(id, state.key);
    state.previous = state.key;
    state.key = "n".repeat(32);
    const page = await render(mailed);
    expect(
      page,
      "an old leave link read as run out while the previous key is set"
    ).not.toContain(said(results.gone));
    expect(page).toContain('method="post"');
  });
});
