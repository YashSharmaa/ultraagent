/**
 * A change is never handed to a job that only reads (FJ1). The cofounder's clean-up of 2026-11-22
 * started three connector jobs, each promising a change it could not make, and each ended "Couldn't
 * confirm". Here a connector job asked to change anything in their apps is not started, so no first
 * line promises it, and the coordinator is told to make the change itself with the tool that makes
 * it. A connector job that only finds things, and every other kind, starts as before. Asks in
 * several apps, languages and lengths, none from a benchmark.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleToFn } from "eve/schedules";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import type * as EveTools from "eve/tools";
import type * as Start from "@agent/lib/orchestration/start";
import type * as Tasks from "@db/services/tasks";
import type * as Messaging from "@db/services/messaging";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

const started = vi.hoisted(() => ({ jobs: new Array<string>() }));

vi.mock("@agent/lib/orchestration/start", async (importOriginal) => ({
  ...(await importOriginal<typeof Start>()),
  startTaskFromTurn: vi.fn<typeof Start.startTaskFromTurn>(
    (_context, _turn, job) => {
      started.jobs.push(job.label);
      return Promise.resolve({ started: true, id: "job-1", note: "Started." });
    }
  ),
  turnHoldsOneMessage: () => Promise.resolve(true),
}));
vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db/services/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof Tasks>()),
  openTasksOfConversation: () => Promise.resolve([]),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<typeof Messaging>()),
  turnHasDocument: () => Promise.resolve(false),
}));

import { connectorChangesNothing, default as tasks } from "@agent/tools/tasks";

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "simulator",
    conversationId: "conversation-1",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "dev",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "abcdefabcdefabcd",
  }),
  initiator: null,
};
const context = { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() };

/** start_task as a person's turn holds it. */
async function startTool() {
  const resolved = await evaluateDynamic(tasks, dynamicContextFor({ auth }));
  return dynamicTool(resolved, "start_task");
}

beforeEach(() => {
  started.jobs.length = 0;
});

const asks = [
  {
    app: "mail, English",
    label: "Clear promo mail",
    assignment:
      "Find every email from three shopping senders in the last month and move them to Trash.",
  },
  {
    app: "mail, Hindi",
    label: "Promo hatao",
    assignment:
      "Pichhle hafte ke sabhi Zoomcart promo emails dhoondo aur unsubscribe karo.",
  },
  {
    app: "calendar, Spanish",
    label: "Mover reuniones",
    assignment:
      "Mueve todas las reuniones del viernes con el equipo de ventas al lunes a las 10.",
  },
  {
    app: "contacts and CRM, one line",
    label: "Fix deal stage",
    assignment: "Set the Northbay deal to closed won.",
  },
  {
    app: "team chat, long",
    label: "Post the summary",
    assignment:
      "Read the last week of the launch channel, write a summary of what was decided and who owns what, and post it in the channel as me, then mark every thread there as done.",
  },
  {
    app: "mail, Japanese",
    label: "メール整理",
    assignment:
      "先週のニュースレターをすべてアーカイブして、配信停止してください。",
  },
] as const;

describe("a change asked of a connector job (FJ1)", () => {
  for (const ask of asks) {
    it(`is not started, and the coordinator makes it itself (${ask.app})`, async () => {
      const tool = await startTool();
      const answer = await tool.execute(
        {
          kind: "connector",
          label: ask.label,
          first_line: "I'll make that change and tell you what changed.",
          assignment: ask.assignment,
          changes: true,
        },
        context
      );
      expect(answer).toEqual(connectorChangesNothing);
      expect(started.jobs).toEqual([]);
    });
  }

  for (const ask of [
    {
      app: "mail, a csv",
      label: "This week's senders",
      assignment:
        "Make a csv of everyone who emailed me this week: sender, subject, date.",
    },
    {
      app: "calendar, a spreadsheet in Hindi",
      label: "मीटिंग की सूची",
      assignment:
        "पिछले महीने की सारी मीटिंग्स की एक स्प्रेडशीट बना दो, तारीख और लोगों के नाम के साथ।",
    },
    {
      app: "contacts, cards",
      label: "Contact cards",
      assignment: "Export my contacts at Northbay as contact cards.",
    },
  ] as const) {
    it(`is not started for a file either, and the coordinator makes it itself (${ask.app}, MZ4)`, async () => {
      const tool = await startTool();
      const answer = await tool.execute(
        {
          kind: "connector",
          label: ask.label,
          first_line: "I'll put that together.",
          assignment: ask.assignment,
          changes: true,
        },
        context
      );
      expect(answer).toEqual(connectorChangesNothing);
      expect(connectorChangesNothing.note).toMatch(/make_document/u);
      expect(started.jobs).toEqual([]);
    });
  }

  it("names the tools that make the change, and promises nothing", () => {
    expect(connectorChangesNothing.note).toMatch(/gmail-update/u);
    expect(connectorChangesNothing.note).toMatch(/mail-unsubscribe/u);
    expect(connectorChangesNothing.note).toMatch(
      /Say only what a tool has done/u
    );
  });

  it("still starts a connector job that only finds things", async () => {
    const tool = await startTool();
    const answer = await tool.execute(
      {
        kind: "connector",
        label: "Bills this week",
        first_line: "Checking the last 3 days of mail for bills due this week.",
        assignment: "Find every bill due this week in the last 3 days of mail.",
      },
      context
    );
    expect(answer).toMatchObject({ started: true });
    expect(started.jobs).toEqual(["Bills this week"]);
  });

  it("starts a browser job that changes something on a site, as before", async () => {
    const tool = await startTool();
    const answer = await tool.execute(
      {
        kind: "research",
        label: "Compare banks",
        first_line: "Checking fees at the 3 biggest banks.",
        assignment: "Compare savings account fees at three banks.",
        changes: true,
      },
      context
    );
    expect(answer).toMatchObject({ started: true });
  });
});
