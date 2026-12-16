/**
 * OWN8: the offer to keep made files in a store goes only where that store is theirs to have. An
 * Outlook held through a connection its owner made was once offered Google Drive.
 * Someone on Microsoft alone gets no offer; someone Google holds the mail or files of, or with
 * nothing connected, gets Google's as before, its words naming the store. The account rows, the
 * destination row and Google's connector are the boundaries faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { providersFrom } from "@core/work/providers";
import type { Providers } from "@core/work/providers";

interface State {
  providers: Providers | undefined;
}

const state = vi.hoisted((): State => ({ providers: undefined }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/work/providers", () => ({
  providersOf: () => Promise.resolve(state.providers),
}));
vi.mock("@db/services/destinations", () => ({
  readFileDestination: () => Promise.resolve(undefined),
  chooseFileDestination: () => Promise.resolve(),
  claimStoreOffer: () => Promise.resolve(true),
  openPickerWait: () => Promise.resolve(),
}));
vi.mock("@db/services/connectors", () => ({
  readConnectorAccount: () => Promise.resolve(undefined),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
}));

const { destinationOf } = await import("@agent/lib/documents/stores");

/** Google's connector, which can ask for `drive.file`: all of the stack the offer reads. */
const stack: Parameters<typeof destinationOf>[1] =
  // SAFETY: `destinationOf` reads the stack's `connectorFor` alone, and this answers it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one door the offer reads.
  { connectorFor: () => ({ unaskable: () => Promise.resolve([]) }) } as never;
const ctl = { market: "au", signal: new AbortController().signal };

describe("the store offer follows the account they use (OWN8)", () => {
  beforeEach(() => {
    state.providers = undefined;
  });

  it("is never made to someone on Microsoft alone, held or ours", async () => {
    state.providers = providersFrom({
      accounts: [],
      heldOutlook: "active",
      microsoftFiles: false,
    });
    expect(await destinationOf("user-1", stack, ctl)).toEqual({
      to: "phone",
      offer: false,
    });
    state.providers = providersFrom({
      accounts: [
        {
          provider: "microsoft",
          status: "active",
          abilities: ["mail.read", "calendar.read"],
        },
      ],
      microsoftFiles: false,
    });
    expect(await destinationOf("user-1", stack, ctl)).toEqual({
      to: "phone",
      offer: false,
    });
  });

  it("is made, as before, to someone on Google, or with nothing connected", async () => {
    state.providers = providersFrom({
      accounts: [
        { provider: "google", status: "active", abilities: ["mail.read"] },
      ],
      microsoftFiles: false,
    });
    expect(await destinationOf("user-1", stack, ctl)).toEqual({
      to: "phone",
      offer: true,
    });
    state.providers = providersFrom({ accounts: [], microsoftFiles: false });
    expect(await destinationOf("user-1", stack, ctl)).toEqual({
      to: "phone",
      offer: true,
    });
  });

  it("makes none where their accounts cannot be read", async () => {
    state.providers = undefined;
    expect(await destinationOf("user-1", stack, ctl)).toEqual({
      to: "phone",
      offer: false,
    });
  });

  it("names the store in its words", () => {
    expect(controlPlane.copy.files.storeOffer).toContain("{{store}}");
    expect(
      controlPlane.copy.files.storeOffer.replaceAll("{{store}}", "Google Drive")
    ).toBe(
      "Want files like this in your Google Drive instead? Say yes and I'll send you a link to allow it."
    );
  });
});
