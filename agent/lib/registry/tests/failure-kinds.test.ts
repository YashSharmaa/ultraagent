/**
 * Every error class a tool call can surface from a port, by type (decision ONP7; the cold check of
 * ONP1): the gate rethrows the last adapter's own error when a chain runs out (`compose/gate.ts`),
 * so `AdapterNotBuiltError`, `PortUnsupportedError`, `RequiredParamMissingError` and every other
 * class `core/ports/common.ts` exports reach a tool. Each is held here to the meaning the model
 * reads in its place. The classes are enumerated from the modules themselves: `common.ts`'s from
 * its exports, and every other port module's from its source, so a new class fails this test until
 * it has a row; and a port failure keeps its own words only where `failure-kinds.ts` lists its
 * class as written for the model that reads it.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import { SlotRefusedError } from "@core/ports/booking/groceries";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import {
  BrowserBusyError,
  BrowserFieldError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldBackError,
  BrowserHeldError,
  BrowserOptionMissingError,
  BrowserPacedError,
  BrowserPageTimeoutError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
  BrowserStepFailedError,
  PageFileRefusedError,
  ProfileWriterConflictError,
} from "@core/ports/browser";
import { LiveInputRefusedError } from "@core/ports/browser-live";
import { ChannelSendError } from "@core/ports/channel";
import * as common from "@core/ports/common";
import {
  BoundaryMissingError,
  ComputeUnreachableError,
  MachineFileTooLargeError,
  MachineGoneError,
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  TemplateMissingError,
} from "@core/ports/compute";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import { LlmUnavailableError } from "@core/ports/llm";
import { NotStartedError } from "@core/ports/pacing";
import {
  PageStatusError,
  RateLimitedError,
  TurnedAwayError,
} from "@core/ports/page-read";
import { QuotaStoreDownError } from "@core/ports/quota-shared";
import { AnswerTooLargeError } from "@core/ports/read-body";
import { treeFiles } from "@tests/source/tree-files";
import { failureKindOf } from "../failure-kinds";
import type { FailureKind } from "../failure-kinds";

/** One of each class `common.ts` exports, made as its callers make it, and what it means. */
const commonRows = {
  // A bare error is read by its code, then its `retryable`: this code has no meaning of its own.
  PortError: [
    () => new common.PortError("x.unlisted", "vendor-x said 418."),
    "stopped",
  ],
  VendorStatusError: [
    () =>
      new common.VendorStatusError("x.status", "vendor-x said 503.", {
        status: 503,
        reason: "backend",
        retryable: false,
      }),
    "passing",
  ],
  EmptyChainError: [
    () => new common.EmptyChainError("in", "team-chat", []),
    "lasting",
  ],
  PortDeniedError: [() => new common.PortDeniedError([]), "lasting"],
  ApprovalRequiredError: [
    () => new common.ApprovalRequiredError("rules.x"),
    "needs_yes",
  ],
  RequiredParamMissingError: [
    () => new common.RequiredParamMissingError("vendor-x", "store"),
    "lasting",
  ],
  AdapterNotBuiltError: [
    () => new common.AdapterNotBuiltError("vendor-x"),
    "lasting",
  ],
  PortUnsupportedError: [
    () => new common.PortUnsupportedError("vendor-x", "threads"),
    "lasting",
  ],
  PortDeadlineError: [() => new common.PortDeadlineError(), "passing"],
} as const satisfies Readonly<
  Record<string, readonly [make: () => Error, kind: FailureKind]>
>;

/**
 * Every error class another port module exports, and what a failure of it with no meaningful code
 * or field of its own means: `own` where its words were written for the model that reads it.
 */
const portRows = {
  AnswerTooLargeError: [AnswerTooLargeError, "stopped"],
  ScreenUnavailableError: [ScreenUnavailableError, "stopped"],
  LlmUnavailableError: [LlmUnavailableError, "stopped"],
  ChannelSendError: [ChannelSendError, "stopped"],
  QuotaStoreDownError: [QuotaStoreDownError, "passing"],
  NotStartedError: [NotStartedError, "passing"],
  PartnerRefusedError: [PartnerRefusedError, "lasting"],
  OrderRefusedError: [OrderRefusedError, "lasting"],
  SlotRefusedError: [SlotRefusedError, "lasting"],
  TurnedAwayError: [TurnedAwayError, "own"],
  RateLimitedError: [RateLimitedError, "own"],
  PageStatusError: [PageStatusError, "own"],
  BrowserGoneError: [BrowserGoneError, "own"],
  ProfileWriterConflictError: [ProfileWriterConflictError, "own"],
  BrowserRefusedError: [BrowserRefusedError, "own"],
  BrowserPacedError: [BrowserPacedError, "own"],
  BrowserFocusMovedError: [BrowserFocusMovedError, "own"],
  BrowserOptionMissingError: [BrowserOptionMissingError, "own"],
  BrowserFieldError: [BrowserFieldError, "own"],
  BrowserPageTimeoutError: [BrowserPageTimeoutError, "own"],
  BrowserStepFailedError: [BrowserStepFailedError, "own"],
  BrowserSiteRefusedError: [BrowserSiteRefusedError, "own"],
  BrowserHeldBackError: [BrowserHeldBackError, "own"],
  BrowserBusyError: [BrowserBusyError, "own"],
  BrowserHeldError: [BrowserHeldError, "own"],
  PageFileRefusedError: [PageFileRefusedError, "own"],
  LiveInputRefusedError: [LiveInputRefusedError, "own"],
  MachineGoneError: [MachineGoneError, "own"],
  MachineQueuedError: [MachineQueuedError, "own"],
  MachineRefusedError: [MachineRefusedError, "own"],
  BoundaryMissingError: [BoundaryMissingError, "own"],
  TemplateMissingError: [TemplateMissingError, "own"],
  ProjectGenerationError: [ProjectGenerationError, "own"],
  ProjectUnavailableError: [ProjectUnavailableError, "own"],
  MachineFileTooLargeError: [MachineFileTooLargeError, "own"],
  ComputeUnreachableError: [ComputeUnreachableError, "own"],
} as const satisfies Readonly<
  Record<string, readonly [{ readonly prototype: Error }, FailureKind | "own"]>
>;

/** The names of the classes a module's source exports that extend another (not only implement). */
function exportedSubclassesIn(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest
  );
  return source.statements.flatMap((statement) =>
    ts.isClassDeclaration(statement) &&
    statement.name !== undefined &&
    (statement.heritageClauses ?? []).some(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword
    ) &&
    (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0
      ? [statement.name.text]
      : []
  );
}

/** Every port module's source but `common.ts`'s, its tests left out. */
const portSources = treeFiles("core/ports").filter(
  (file) =>
    file.endsWith(".ts") &&
    !file.endsWith(".test.ts") &&
    !file.includes("/tests/") &&
    file !== "core/ports/common.ts"
);

/**
 * An instance of a class with no meaningful code, typed field or `retryable`, made without its
 * constructor (each takes arguments of its own): a code no table names, a refusal that will not
 * pass, a send that provably never left.
 */
function plainInstanceOf(kind: { readonly prototype: Error }) {
  const made: unknown = Object.create(kind.prototype);
  if (!(made instanceof Error)) throw new Error("Not an error class.");
  return Object.assign(made, {
    code: "x.unlisted",
    retryable: false,
    message: "vendor-x said so.",
    refusal: "not_allowed",
    landing: "not_sent",
    landed: [],
    transient: false,
  });
}

describe("every error class a tool call can surface, by type (ONP7)", () => {
  it("has a row for every error class core/ports/common.ts exports, and none it does not", () => {
    const exported = Object.entries(common).flatMap(([name, value]) =>
      value instanceof Function && value.prototype instanceof Error
        ? [name]
        : []
    );
    expect(exported.toSorted()).toEqual(Object.keys(commonRows).toSorted());
    // The source says the same: every class it declares that extends another is a row.
    expect(exportedSubclassesIn("core/ports/common.ts").toSorted()).toEqual(
      Object.keys(commonRows).toSorted()
    );
  });

  it.each(Object.entries(commonRows))(
    "reads %s as its meaning, never its own words",
    (_, [make, kind]) => {
      expect(failureKindOf(make())).toBe(kind);
    }
  );

  it("has a row for every error class every other port module exports", () => {
    expect(portSources.length).toBeGreaterThan(50);
    const declared = portSources.flatMap((file) => exportedSubclassesIn(file));
    expect(declared.toSorted()).toEqual(Object.keys(portRows).toSorted());
  });

  it.each(Object.entries(portRows))(
    "reads %s, with nothing meaningful of its own, as its row says",
    (_, [kind, meaning]) => {
      expect(failureKindOf(plainInstanceOf(kind)) ?? "own").toBe(meaning);
    }
  );

  it("reads a port failure of a class nobody listed as a note, never its own words", () => {
    class NewPortError extends common.PortError {}
    expect(failureKindOf(new NewPortError("x.new", "Adapter x said so."))).toBe(
      "stopped"
    );
    expect(
      failureKindOf(
        new NewPortError("x.new", "Adapter x said so.", { retryable: true })
      )
    ).toBe("passing");
  });

  it("leaves an error a tool wrote for the model in its own words", () => {
    expect(failureKindOf(new Error("Not available here."))).toBeUndefined();
  });
});
