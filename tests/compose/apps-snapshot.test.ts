/**
 * The catalogue snapshot, all of it (DCAT1 to DCAT3): every rule the snapshot applies holds for
 * every app it carries, and the reviewed lists agree with what is in it. The repository ships the
 * snapshot empty, since none of the service's catalogue is ours to publish: each check runs on a
 * made-up snapshot of every listed app, read from the fake service by the snapshot's own code, and
 * on the shipped one as well once an operator has read it with `pnpm apps:catalogue`. The empty
 * one is held to the form the snapshot's code writes, and offers no app at all.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyAction } from "@agent/lib/apps/run/classify";
import { catalogueAppFiles } from "@adapters/apps/composio/catalogue/files";
import { composioAppsDefinition } from "@adapters/apps/composio/definition";
import { kindOf } from "@adapters/apps/composio/port";
import {
  catalogueFileTexts,
  identifierArgKey,
  mergedCatalogue,
  schemaFacts,
} from "@adapters/apps/composio/snapshot";
import type {
  Catalogue,
  CatalogueIndex,
} from "@adapters/apps/composio/snapshot";
import { storedCatalogue, storedIndex } from "@adapters/apps/composio/stored";
import { appCatalogue, appConnections } from "@config/settings";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import {
  madeUpCatalogue,
  madeUpSnapshot,
} from "@tests/helpers/made-up-catalogue";

const listed = new Set<string>([
  ...appCatalogue.offered,
  ...appCatalogue.offeredAtInternal,
  ...Object.keys(appCatalogue.ownAppsAtInternal),
]);

/** The snapshot's own rules, run on one argument key alone. */
const factsOfKey = (key: string) =>
  schemaFacts(
    { type: "object", properties: { [key]: { type: "string" } } },
    undefined
  );

/** Every check on one snapshot: whole, its index, and the apps its loaders name. */
function snapshotChecks(
  name: string,
  catalogue: Catalogue,
  index: CatalogueIndex,
  loaders: readonly string[]
) {
  const every = catalogue.toolkits.flatMap((toolkit) =>
    toolkit.actions.map((action) => ({ app: toolkit.app, action }))
  );

  describe(`the whole snapshot, ${name}`, () => {
    it("holds exactly the listed apps, every one found, and never a Google, YouTube or Stripe app", () => {
      expect(catalogue.absent).toEqual([]);
      expect(
        catalogue.toolkits.map((toolkit) => toolkit.app).toSorted()
      ).toEqual([...listed].toSorted());
      const never = new Set<string>(appConnections.neverOffered);
      for (const { app } of catalogue.toolkits) {
        expect(never.has(app)).toBe(false);
        expect(app.startsWith("google") || app.startsWith("youtube")).toBe(
          false
        );
        expect(app).not.toBe("stripe");
      }
    });

    it("offers a read only on a read-only hint alone and no link argument; anything else is a change", () => {
      const misread = every.filter(
        ({ action }) =>
          kindOf(action) === "read" &&
          (action.tags.join(",") !== "readOnlyHint" ||
            action.urlArgs.length > 0)
      );
      expect(misread).toEqual([]);
      const unhinted = every.filter(({ action }) => action.tags.length === 0);
      expect(unhinted.every(({ action }) => kindOf(action) === "write")).toBe(
        true
      );
      const linked = every.filter(({ action }) => action.urlArgs.length > 0);
      expect(linked.length).toBeGreaterThan(0);
      expect(linked.every(({ action }) => kindOf(action) === "write")).toBe(
        true
      );
    });

    it("keeps no argument named as a file, and every identifier and link key is one of the action's own", () => {
      const wrong = every.flatMap(({ action }) => [
        ...action.argumentKeys
          .filter((key) => factsOfKey(key).file)
          .map((key) => `${action.action}.${key} is a file`),
        ...action.identifierArgs
          .filter(
            (key) =>
              !action.argumentKeys.includes(key) ||
              !identifierArgKey(key) ||
              !factsOfKey(key).identifierArgs.includes(key)
          )
          .map((key) => `${action.action}.${key} is not an identifier`),
        ...action.urlArgs
          .filter((key) => !action.argumentKeys.includes(key))
          .map((key) => `${action.action}.${key} is not an argument`),
      ]);
      expect(wrong).toEqual([]);
    });

    it("never names a recipient as an identifier, in any app", () => {
      for (const key of ["to", "cc", "bcc", "recipient_ids", "toUserId"]) {
        expect(identifierArgKey(key)).toBe(false);
      }
      const recipients = every.flatMap(({ action }) =>
        action.identifierArgs
          .filter((key) => /recipient|(?:^|_)(?:to|cc|bcc)(?:_|$)/iu.test(key))
          .map((key) => `${action.action}.${key}`)
      );
      expect(recipients).toEqual([]);
    });

    it("offers no barred action, and every barred slug is one the snapshot really withheld", () => {
      const barred = new Set<string>(appCatalogue.barredActions);
      expect(every.filter(({ action }) => barred.has(action.action))).toEqual(
        []
      );
      const withheld = new Set(
        catalogue.toolkits.flatMap((toolkit) =>
          toolkit.withheld
            .filter((entry) => entry.why === "barred")
            .map((entry) => entry.action)
        )
      );
      expect([...withheld].toSorted()).toEqual([...barred].toSorted());
    });

    it("offers none of the reviewed actions that act outside the person's view under a read's hint (DLX1)", () => {
      // Each one, by the service's own summary, starts an export job, opens a profile on another
      // agent's screen, makes a link or a copy token for someone else, or changes many tickets at
      // once. A hint cannot hold them, so a reviewer named each slug.
      const reviewed = [
        "BOX_CREATE_ZIP_DOWNLOAD",
        "DROPBOX_GET_COPY_REFERENCE",
        "FRESHDESK_EXPORT_CONTACTS",
        "INTERCOM_CREATE_DATA_EXPORT",
        "MAILCHIMP_ADD_EXPORT",
        "ZENDESK_CREATE_SUSPENDED_TICKETS_EXPORT",
        "ZENDESK_OPEN_USERS_PROFILE_IN_AGENT_BROWSER",
        "ZENDESK_UPDATE_MANY_TICKETS",
        "ZOOM_CREATE_WHITEBOARD_EXPORT",
      ];
      const offered = new Set(every.map(({ action }) => action.action));
      expect(reviewed.filter((slug) => offered.has(slug))).toEqual([]);
      const barred = new Set<string>(appCatalogue.barredActions);
      expect(reviewed.filter((slug) => !barred.has(slug))).toEqual([]);
    });

    it("offers a money app's reads and withholds every one of its changes", () => {
      const money = catalogue.toolkits.filter((toolkit) =>
        appCatalogue.writesOff.some((app) => app === toolkit.app)
      );
      expect(money.map((toolkit) => toolkit.app)).toEqual(["quickbooks"]);
      for (const toolkit of money) {
        const verdicts = toolkit.actions.map((action) =>
          classifyAction(
            {
              app: toolkit.app,
              action: action.action,
              kind: kindOf(action),
              returnsFile: false,
            },
            appCatalogue.writesOff
          )
        );
        expect(
          verdicts.filter((one) => one.kind === "read").length
        ).toBeGreaterThan(0);
        expect(verdicts.filter((one) => one.kind === "change")).toEqual([]);
      }
    });

    // N21 beside CMB10 (WT19): of LinkedIn's shipped actions only the reviewed list ever runs, each one
    // there, and nothing on it reads other people or reaches them.
    it("runs on LinkedIn only the reviewed actions on their own things, each one in the snapshot", () => {
      const linkedin = catalogue.toolkits.find(
        (toolkit) => toolkit.app === "linkedin"
      );
      const runs = (linkedin?.actions ?? [])
        .filter(
          (action) =>
            classifyAction(
              {
                app: "linkedin",
                action: action.action,
                kind: kindOf(action),
                returnsFile: false,
              },
              appCatalogue.writesOff
            ).kind !== "never"
        )
        .map(({ action }) => action)
        .toSorted();
      expect(runs).toEqual([...appCatalogue.onlyTheirOwn.linkedin].toSorted());
      expect(linkedin?.actions.length ?? 0).toBeGreaterThan(runs.length + 10);
      expect(
        runs.filter((slug) =>
          /COMMENT|MESSAGE|INVIT|CONNECT|REACTION|SEARCH|AUDIENCE|NETWORK|COMPANY|ORG/u.test(
            slug
          )
        )
      ).toEqual([]);
    });

    it("gives every app on the internal list a way in: the shared one-tap app or a key", () => {
      for (const app of appCatalogue.offeredAtInternal) {
        const entry = index.toolkits.find((toolkit) => toolkit.app === app);
        expect(entry?.connect.length ?? 0).toBeGreaterThan(0);
        expect(entry?.ours).toBeUndefined();
      }
    });
  });

  describe(`how the barred list is applied (DCAT3, DLX1), ${name}`, () => {
    it("takes a slug barred later out of what is offered, with no read, and keeps it as withheld", () => {
      const first = catalogue.toolkits.find(
        (toolkit) => toolkit.actions.length > 0
      );
      const slug = first?.actions[0]?.action ?? "";
      expect(slug).not.toBe("");
      const merged = mergedCatalogue({
        kept: catalogue,
        fresh: { ...catalogue, toolkits: [], absent: [] },
        listed: catalogue.toolkits.map((toolkit) => toolkit.app),
        barred: [...appCatalogue.barredActions, slug],
      });
      const offered = merged.toolkits.flatMap((toolkit) =>
        toolkit.actions.map((action) => action.action)
      );
      expect(offered).not.toContain(slug);
      expect(
        merged.toolkits.flatMap((toolkit) =>
          toolkit.withheld.filter((entry) => entry.action === slug)
        )
      ).toEqual([{ action: slug, why: "barred" }]);
      expect(offered).toHaveLength(every.length - 1);
    });
  });

  describe(`how the snapshot is kept (DCAT2), ${name}`, () => {
    it("is a small index read at start and one file per app, each loaded only by its own loader", () => {
      expect(JSON.stringify(index).length).toBeLessThan(64 * 1024);
      expect([...loaders].toSorted()).toEqual(
        index.toolkits.map((toolkit) => toolkit.app).toSorted()
      );
      for (const toolkit of catalogue.toolkits) {
        expect(JSON.stringify(toolkit).length).toBeLessThan(1024 * 1024);
      }
    });
  });
}

snapshotChecks(
  "made up",
  await madeUpCatalogue(),
  (await madeUpSnapshot()).index,
  [...(await madeUpSnapshot()).apps.keys()]
);

const shipped = storedIndex();
if (shipped.toolkits.length > 0) {
  snapshotChecks(
    "as shipped",
    await storedCatalogue(),
    shipped,
    Object.keys(catalogueAppFiles)
  );
}

describe.runIf(shipped.toolkits.length === 0)(
  "the snapshot as the repository ships it: empty",
  () => {
    it("is exactly what the snapshot's code writes for no app: an index with none, and no loader", () => {
      expect(shipped.toolkits).toEqual([]);
      expect(shipped.absent).toEqual([]);
      expect(Object.keys(catalogueAppFiles)).toEqual([]);
      for (const file of catalogueFileTexts({ ...shipped, toolkits: [] })) {
        expect(
          readFileSync(`adapters/apps/composio/${file.path}`, "utf8")
        ).toBe(file.text);
      }
    });

    it("offers no app, and refuses one by name before any request", async () => {
      const requests: string[] = [];
      const port = composioAppsDefinition.create({
        env: { COMPOSIO_API_KEY: ["cmp", "test", "x".repeat(16)].join("_") },
        fetch: (input) => {
          requests.push(new Request(input).url);
          return Promise.reject(new Error("no request in this test"));
        },
        now: () => Date.parse("2026-01-01T00:00:00.000Z"),
        routeFor: () => ({ model: "none" }),
      });
      const ctl = {
        market: "us",
        signal: new AbortController().signal,
        policy: strictAppCallPolicy,
      };
      expect(await port.listApps(ctl)).toEqual([]);
      await expect(port.actionsOf({ app: "airtable" }, ctl)).rejects.toSatisfy(
        (error: Error) =>
          error instanceof PortError && error.code === appErrorCodes.notOffered
      );
      expect(
        await port.connectWays({ apps: ["airtable"], policy: undefined }, ctl)
      ).toEqual([]);
      expect(requests).toEqual([]);
    });
  }
);
