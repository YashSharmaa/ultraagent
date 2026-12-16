import {
  defineMemoryProvider,
  type MemoryScopeContext,
  type MemoryTurnStartedContext,
  type MemoryToolsContext,
} from "eve/memory";
// A test's own stand-in tools, by the registry's raw definition: eve takes a description only as
// the door's brand (registry batch 7b, PRG232).
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import personalInfoMemory from "@agent/memory/personal_info";
import workstreamMemory from "@agent/memory/workstreams";
import {
  preserveProfileMemoryCancellation,
  resolveProfileMemoryScope,
} from "@agent/lib/profile-memory";
import type * as UserProfile from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

const derivedWorkspaceId = accessScopeForUser("better-auth:user").workspaceId;

/** Every patch the personal info slot wrote, in place of the table it writes. */
const profileWrites = vi.hoisted((): unknown[] => []);
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({}),
  patchUserProfile: (
    ...[, patch]: Parameters<typeof UserProfile.patchUserProfile>
  ) => {
    profileWrites.push(patch);
    return Promise.resolve({});
  },
}));

describe("profile memory", () => {
  it("shares the canonical workspace across verified authenticators", () => {
    const workspaceId = derivedWorkspaceId;
    expect(
      resolveProfileMemoryScope(
        memoryContext(userPrincipal("messaging", workspaceId))
      )
    ).toBe(workspaceId);
    expect(
      resolveProfileMemoryScope(
        memoryContext(userPrincipal("messaging", workspaceId))
      )
    ).toBe(workspaceId);
  });

  it("disables memory without an authenticated workspace user", () => {
    expect(resolveProfileMemoryScope(memoryContext(null))).toBeNull();
    expect(
      resolveProfileMemoryScope(
        memoryContext({
          ...userPrincipal("runtime", derivedWorkspaceId),
          principalType: "runtime",
        })
      )
    ).toBeNull();
    expect(
      resolveProfileMemoryScope(memoryContext(userPrincipal("messaging")))
    ).toBeNull();
  });

  it("shares personal information with a worker acting for the user", () => {
    expect(
      personalInfoMemory.scope(
        memoryContext(
          {
            attributes: {},
            authenticator: "runtime",
            principalId: "worker",
            principalType: "runtime",
          },
          userPrincipal("messaging", derivedWorkspaceId)
        )
      )
    ).toBe(derivedWorkspaceId);
  });

  // New York runs without what we know about a person. A turn there says so on its message.
  it("turns every slot off for a turn whose market runs without personal memory", () => {
    const withMemory = (personalMemory: string) => ({
      ...userPrincipal("messaging", derivedWorkspaceId),
      attributes: { workspaceId: derivedWorkspaceId, personalMemory },
    });
    const off = memoryContext(withMemory("off"));
    expect(resolveProfileMemoryScope(off)).toBeNull();
    expect(personalInfoMemory.scope(off)).toBeNull();
    expect(workstreamMemory.scope(off)).toBeNull();
    const on = memoryContext(withMemory("on"));
    expect(resolveProfileMemoryScope(on)).toBe(derivedWorkspaceId);
    expect(personalInfoMemory.scope(on)).toBe(derivedWorkspaceId);
    expect(workstreamMemory.scope(on)).toBe(derivedWorkspaceId);
  });

  it("turns a worker's slots off too, when the person it acts for runs without", () => {
    const worker = memoryContext(
      {
        attributes: {},
        authenticator: "runtime",
        principalId: "worker",
        principalType: "runtime",
      },
      {
        ...userPrincipal("messaging", derivedWorkspaceId),
        attributes: {
          workspaceId: derivedWorkspaceId,
          personalMemory: "off",
        },
      }
    );
    expect(personalInfoMemory.scope(worker)).toBeNull();
  });

  it("omits user memory from scheduled reporting turns", () => {
    const context = memoryContext(
      userPrincipal("scheduled-result", derivedWorkspaceId)
    );

    expect(resolveProfileMemoryScope(context)).toBeNull();
    expect(personalInfoMemory.scope(context)).toBeNull();
  });

  it("offers profile updates only during interactive turns", async () => {
    const interactiveTools = await personalInfoMemory.provider.tools(
      memoryToolsContext(userPrincipal("messaging", derivedWorkspaceId))
    );
    expect(Object.keys(interactiveTools ?? {})).toEqual(["update"]);

    const scheduledTools = await personalInfoMemory.provider.tools(
      memoryToolsContext(userPrincipal("scheduled-worker", derivedWorkspaceId))
    );
    expect(scheduledTools).toBeNull();
  });

  it("preserves the turn cancellation reason when recall loses it", async () => {
    const blobAbort = new DOMException(
      "This operation was aborted",
      "AbortError"
    );
    const cancellation = Object.assign(new Error("The turn was cancelled."), {
      name: "TurnCancelledError",
    });
    const controller = new AbortController();
    controller.abort(cancellation);
    const provider = preserveProfileMemoryCancellation(
      defineMemoryProvider({
        recall: {
          async "turn.started"() {
            throw blobAbort;
          },
        },
      })
    );

    await expect(
      provider.recall["turn.started"](memoryOperationContext(controller.signal))
    ).rejects.toBe(cancellation);
  });

  it("does not hide a recall failure while the turn remains active", async () => {
    const blobAbort = new DOMException(
      "This operation was aborted",
      "AbortError"
    );
    const provider = preserveProfileMemoryCancellation(
      defineMemoryProvider({
        recall: {
          async "turn.started"() {
            throw blobAbort;
          },
        },
      })
    );

    await expect(
      provider.recall["turn.started"](
        memoryOperationContext(new AbortController().signal)
      )
    ).rejects.toBe(blobAbort);
  });
});

describe("what memory a turn may keep (SEC-SCHEDULED-DENY, B4's incognito)", () => {
  /** The profile's tools over a framework that offers its own save and remove. */
  async function toolsFor(
    current: MemoryToolsContext["session"]["auth"]["current"]
  ) {
    const provider = preserveProfileMemoryCancellation(
      defineMemoryProvider({
        recall: {
          async "turn.started"() {
            return null;
          },
        },
        tools: () =>
          Promise.resolve({
            save_memory: defineTool({
              description: "Save one note.",
              inputSchema: z.strictObject({ text: z.string() }),
              execute: () => undefined,
            }),
            remove_memory: defineTool({
              description: "Remove one note.",
              inputSchema: z.strictObject({ index: z.number() }),
              execute: () => undefined,
            }),
          }),
      })
    );
    return Object.keys(
      (await provider.tools(memoryToolsContext(current))) ?? {}
    );
  }

  it("gives a job running alone no way to keep or remove, and leaves its recall", async () => {
    expect(
      await toolsFor(userPrincipal("scheduled-worker", derivedWorkspaceId))
    ).toEqual([]);
    // Its scope stays, so recall still reads what is remembered: a null one would end that too.
    expect(
      resolveProfileMemoryScope(
        memoryContext(userPrincipal("scheduled-worker", derivedWorkspaceId))
      )
    ).toBe(derivedWorkspaceId);
  });

  it("gives someone in the chat every tool", async () => {
    expect(
      (
        await toolsFor(userPrincipal("messaging", derivedWorkspaceId))
      ).toSorted()
    ).toEqual([
      "correct_memory",
      "forget_memory",
      "remove_memory",
      "save_memory",
    ]);
  });

  it("lets personal info keep nothing new while incognito, and still clear a field (finding 5)", async () => {
    const incognito = {
      ...userPrincipal("messaging", derivedWorkspaceId),
      attributes: { workspaceId: derivedWorkspaceId, incognito: "on" },
    };
    const tools = await personalInfoMemory.provider.tools(
      memoryToolsContext(incognito)
    );
    const update = tools?.update;
    if (!update?.execute) throw new Error("No personal info update.");
    const context = toolContextFor({
      auth: { current: incognito, initiator: null },
    });
    profileWrites.length = 0;
    const kept = await update.execute(
      { addressLine1: "12 Harbour Street" },
      context
    );
    expect(profileWrites, "an incognito turn wrote personal info").toEqual([]);
    expect(kept).toMatchObject({ refused: "incognito" });
    await update.execute({ addressLine1: null }, context);
    expect(profileWrites).toEqual([{ addressLine1: null }]);
  });

  it("keeps nothing for someone incognito, and still lets them remove and forget", async () => {
    const incognito = {
      ...userPrincipal("messaging", derivedWorkspaceId),
      attributes: { workspaceId: derivedWorkspaceId, incognito: "on" },
    };
    expect((await toolsFor(incognito)).toSorted()).toEqual([
      "forget_memory",
      "remove_memory",
    ]);
  });
});

describe("save_memory with a day (the EQ round, builder D)", () => {
  /** The profile's save, wrapped as a turn gets it, over a save that writes down what it got. */
  async function savingInto(kept: string[]) {
    const provider = preserveProfileMemoryCancellation(
      defineMemoryProvider({
        recall: {
          async "turn.started"() {
            return null;
          },
        },
        tools: () =>
          Promise.resolve({
            save_memory: defineTool({
              description: "Save one note.",
              inputSchema: z.strictObject({ text: z.string() }),
              execute: ({ text }) => {
                kept.push(text);
              },
            }),
          }),
      })
    );
    const tools = await provider.tools(
      memoryToolsContext(userPrincipal("messaging", derivedWorkspaceId))
    );
    const save = tools?.save_memory;
    if (!save) throw new Error("No save_memory.");
    return save;
  }

  const context = toolContextFor({
    auth: {
      current: userPrincipal("messaging", derivedWorkspaceId),
      initiator: null,
    },
  });

  it("keeps an ordinary note until the day after it, plus one, where it cannot be a moment", async () => {
    const kept: string[] = [];
    const save = await savingInto(kept);
    await save.execute(
      {
        text: "[moment 2026-12-01 party] job interview at Northwind",
        on: "2026-11-14T10:00",
      },
      context
    );
    expect(kept).toEqual(["job interview at Northwind [until 2026-11-16]"]);
  });

  it("keeps nothing of a check-in after something that reads as health, if it cannot be a moment", async () => {
    const kept: string[] = [];
    const save = await savingInto(kept);
    const said = await save.execute(
      {
        text: "mum's surgery at the hospital",
        on: "2026-11-14",
        check_in: true,
      },
      context
    );
    expect(kept).toEqual([]);
    expect(said).toMatchObject({ saved: false });
  });
});

function memoryOperationContext(
  abortSignal: AbortSignal
): MemoryTurnStartedContext {
  return {
    abortSignal,
    async getSandbox() {
      throw new Error("Sandbox access is outside this focused test.");
    },
    memory: {
      scope: {
        key: "personal-info-key",
        namespace: "profile-memory-v1",
        value: "personal:workspace",
      },
      slot: "profile",
    },
    messages: [],
    operationId: "memory-operation",
    session: {
      auth: {
        current: userPrincipal("messaging", "personal:workspace"),
        initiator: null,
      },
      id: "session",
      turn: { id: "turn", sequence: 1 },
    },
    turn: { id: "turn", input: [], sequence: 1 },
  };
}

function memoryToolsContext(
  current: MemoryToolsContext["session"]["auth"]["current"],
  initiator: MemoryToolsContext["session"]["auth"]["initiator"] = null
): MemoryToolsContext {
  return {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    memory: {
      scope: {
        key: "personal-info-key",
        namespace: "personal-info-v1",
        value: derivedWorkspaceId,
      },
      slot: "personal_info",
    },
    session: {
      auth: { current, initiator },
      id: "session",
    },
  };
}

function memoryContext(
  current: MemoryScopeContext["session"]["auth"]["current"],
  initiator: MemoryScopeContext["session"]["auth"]["initiator"] = null
): MemoryScopeContext {
  return {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: {
      auth: { current, initiator },
      id: "session",
    },
  };
}

function userPrincipal(
  authenticator: string,
  workspaceId?: string
): NonNullable<MemoryScopeContext["session"]["auth"]["current"]> {
  return {
    attributes: workspaceId === undefined ? {} : { workspaceId },
    authenticator,
    principalId: "better-auth:user",
    principalType: "user",
  };
}
