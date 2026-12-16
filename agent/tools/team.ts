/**
 * Teams and shared brand kits (field round 2, B9; plan ask 4; decisions TMK1 to TMK12). A sales
 * team keeps one kit, learned from the deck or Word file an admin sends, and every deck, Word file,
 * PDF and page made for any member is drawn in it. A person is in a team only by their own yes in
 * their own chat, to a code an admin passed them; before that they see nothing of it but its name.
 * Leaving or disconnecting teams takes what they added with them, at once, and a kit left with no
 * admin goes too. Everything here is behind `features.teamsConnector`, off where a market opens.
 */
import { createHash, randomInt } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { teams as teamSettings } from "@config/settings";
import { sniffMedia } from "@core/media/sniff";
import { quotedFrom } from "@core/teams/kit";
import { teamNameOf, teamRoles } from "@core/teams/model";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { bodiesInContext } from "@db/services/messaging";
import {
  createTeam,
  departAllTeams,
  departTeam,
  inviteNamed,
  inviteToTeam,
  joinTeam,
  kitSeenBy,
  setTeamKit,
  teamItemsSeenBy,
  teamsOf,
} from "@db/services/teams";
import type { CallItemRef } from "@db/services/teams";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { slotApproval } from "@agent/lib/messaging/taint";
import { callItemsOutOfStore } from "@agent/lib/teams/calls";
import { teamFolder } from "@agent/lib/teams/folder-tool";
import { kitFromFile, teamsOn } from "@agent/lib/teams/kits";
import { turnStack } from "@agent/lib/turn-stack";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { attachmentPath } from "@agent/subagents/browser-agent/lib/their-files";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const teamCreateWords = toolWords("tool/team-create");
const teamInviteWords = toolWords("tool/team-invite");
const teamJoinWords = toolWords("tool/team-join");
const teamKitWords = toolWords("tool/team-kit");

type Ctx = ToolContext;

const notHere = {
  done: false,
  note: "Teams work only in their own chat with you, not in a group.",
};

/** The person this turn is for, in their own direct chat, in a market with teams on. */
function whose(ctx: Ctx) {
  const found = buyerOf(ctx.session.auth);
  return found && found.turn.inGroup !== true && teamsOn(found.turn.market)
    ? found
    : undefined;
}

const teamField = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .optional()
  .describe(teamInviteWords.parameter("team"));

/** The one team they mean: by name among theirs, or the only one they are in. */
async function teamMeant(userId: string, named: string | undefined) {
  const mine = await teamsOf(db, userId);
  if (named === undefined)
    return mine.length === 1
      ? { team: mine[0], mine }
      : { team: undefined, mine };
  const wanted = teamNameOf(named)?.toLowerCase();
  return {
    team: mine.find((team) => team.name.toLowerCase() === wanted),
    mine,
  };
}

function whichTeamNote(mine: readonly { readonly name: string }[]) {
  return mine.length === 0
    ? "They are not in a team. Offer to start one with team-create."
    : `Ask which team, in one line: ${mine.map((team) => team.name).join(", ")}.`;
}

const refusals = {
  too_many_teams: `They are in ${String(teamSettings.maxTeamsPerPerson)} teams already, the most there can be. Leaving one makes room.`,
  not_admin: "Only an admin of that team can do that. Say so in a line.",
  not_member: "They are not in that team.",
  full: `That team has ${String(teamSettings.maxMembers)} people and invites, the most there can be.`,
  wrong_code:
    "That code is not one we know. Ask them to check the eight digits with whoever sent it.",
  expired: "That code has expired. Whoever sent it can make a new one.",
  already_in: "They are in that team already.",
} as const;

// Create, invite, join ---------------------------------------------------------------------------

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .describe(teamCreateWords.parameter("name")),
});

export const teamCreate = registeredTool("tool/team-create", {
  availableInSubagents: false,
  inputSchema: createSchema,
  approval: slotApproval<z.infer<typeof createSchema>>("team-create", {
    ask: (input, notes) =>
      `${notes} Start a team called "${input.name}"?`.trim(),
  }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const name = teamNameOf(input.name);
    if (!name)
      return { done: false, note: "A team's name is 2 to 60 characters." };
    const made = await createTeam(db, {
      userId: who.userId,
      name,
      market: who.turn.market,
      now: Date.now(),
      maxTeamsPerPerson: teamSettings.maxTeamsPerPerson,
    });
    if (!made.ok) return { done: false, note: refusals[made.why] };
    return {
      done: true,
      note: `"${name}" is started, with them as its admin. Offer, in one line, to invite people (team-invite) and to learn the team's look from a deck or Word file they send (team-kit).`,
    };
  },
});

const inviteSchema = z.object({
  team: teamField,
  role: z
    .enum(teamRoles)
    .optional()
    .describe(teamInviteWords.parameter("role")),
});

export const teamInvite = registeredTool("tool/team-invite", {
  availableInSubagents: false,
  inputSchema: inviteSchema,
  approval: slotApproval<z.infer<typeof inviteSchema>>("team-invite", {
    ask: (input, notes) =>
      `${notes} Make an invite code${input.team ? ` for ${input.team}` : ""}${input.role === "admin" ? " for an admin" : ""}?`.trim(),
  }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const { team, mine } = await teamMeant(who.userId, input.team);
    if (!team) return { done: false, note: whichTeamNote(mine) };
    const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    const made = await inviteToTeam(db, {
      teamId: team.id,
      userId: who.userId,
      code,
      role: input.role ?? "member",
      now: Date.now(),
      hours: teamSettings.inviteHours,
      maxMembers: teamSettings.maxMembers,
    });
    if (!made.ok) return { done: false, note: refusals[made.why] };
    return {
      done: true,
      code,
      note: `Give them the code ${code} on its own line, to pass on: whoever gets it messages you "join team ${code}" in their own chat and says yes. It works once, for ${String(teamSettings.inviteHours)} hours. Nothing is sent to anyone by us.`,
    };
  },
});

const joinSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{8}$/u)
    .describe(teamJoinWords.parameter("code")),
});

export const teamJoin = registeredTool("tool/team-join", {
  availableInSubagents: false,
  inputSchema: joinSchema,
  approval: slotApproval<z.infer<typeof joinSchema>>("team-join", {
    always: true,
    ask: (_input, notes) =>
      `${notes} Okay to join this team? Its members will see what you add to it, and the files I make you will use its brand kit. You can leave any time, and what you added goes with you.`.trim(),
  }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const now = Date.now();
    const named = await inviteNamed(db, input.code, now);
    if (!named) return { done: false, note: refusals.wrong_code };
    const joined = await joinTeam(db, {
      code: input.code,
      userId: who.userId,
      now,
      maxTeamsPerPerson: teamSettings.maxTeamsPerPerson,
    });
    if (!joined.ok) return { done: false, note: refusals[joined.why] };
    return {
      done: true,
      team: joined.name,
      role: joined.role,
      note: `They are in ${joined.name} now${joined.role === "admin" ? ", as an admin" : ""}. Say so in a line; files you make them use its kit from here.`,
    };
  },
});

// See and leave ----------------------------------------------------------------------------------

export const teamList = registeredTool("tool/team-list", {
  availableInSubagents: false,
  inputSchema: z.object({ team: teamField }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const mine = await teamsOf(db, who.userId);
    const shown = input.team
      ? mine.filter(
          (team) =>
            team.name.toLowerCase() ===
            teamNameOf(input.team ?? "")?.toLowerCase()
        )
      : mine;
    const withItems = await Promise.all(
      shown.map(async (team) => ({
        name: team.name,
        role: team.role,
        people: team.members,
        brandKit: team.hasKit,
        items: (await teamItemsSeenBy(db, who.userId, team.id))
          .slice(0, 20)
          .map((item) => ({
            kind: item.kind,
            title: item.title,
            yours: item.mine,
          })),
      }))
    );
    return {
      teams: withItems,
      note:
        mine.length === 0
          ? "They are not in any team."
          : "Say it plainly, a line a team.",
    };
  },
});

/**
 * Their call digests and tracker rows out of the team's store once they are out of the team
 * (WCF6): each Doc to their bin and each row cleared, on their own Google connection, as a forget
 * does. The team already no longer lists them; with none, nothing is reached.
 */
async function callItemsOut(
  userId: string,
  market: string,
  items: readonly CallItemRef[]
) {
  if (items.length === 0) return { removed: [], kept: [] };
  return callItemsOutOfStore({
    userId,
    market,
    items: items.map((item) => ({ ...item, userId })),
  });
}

/** What the team's store would not take, said plainly, never as gone (RTP2). */
function keptInStoreNote(kept: number) {
  return kept > 0
    ? ` Say too, in the same line, that ${String(kept)} call digest or tracker row file(s) of theirs in the team's Drive could not be taken out from here: the team no longer lists them, and they can delete them in Drive.`
    : "";
}

const leaveSchema = z.object({ team: teamField });

export const teamLeave = registeredTool("tool/team-leave", {
  availableInSubagents: false,
  inputSchema: leaveSchema,
  approval: slotApproval<z.infer<typeof leaveSchema>>("team-leave", {
    always: true,
    ask: (input, notes) =>
      `${notes} Okay to leave ${input.team ?? "your team"}? What you added to it goes with you.`.trim(),
  }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const { team, mine } = await teamMeant(who.userId, input.team);
    if (!team) return { done: false, note: whichTeamNote(mine) };
    const out = await departTeam(db, {
      teamId: team.id,
      userId: who.userId,
      reason: "left",
    });
    if (!out.ok) return { done: false, note: refusals[out.why] };
    const store = await callItemsOut(
      who.userId,
      who.turn.market,
      out.callItems
    );
    return {
      done: true,
      note: `They left ${team.name}; ${String(out.items)} thing${out.items === 1 ? "" : "s"} they added went with them${out.kitGone ? ", and the team's brand kit is gone" : ""}${out.teamEnded ? ". Nobody is left, so the team has ended" : ""}. Say so in a line.${keptInStoreNote(store.kept.length)}`,
    };
  },
});

export const teamDisconnect = registeredTool("tool/team-disconnect", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  approval: slotApproval<Record<string, never>>("team-disconnect", {
    always: true,
    ask: (_input, notes) =>
      `${notes} Okay to leave every team you're in? What you added to them goes with you.`.trim(),
  }),
  async execute(_input, context) {
    const found = buyerOf(context.session.auth);
    // Leaving works with teams off too: nobody is ever stuck in one.
    if (!found || found.turn.inGroup === true) return notHere;
    const out = await departAllTeams(db, found.userId, "disconnected");
    const store = await callItemsOut(
      found.userId,
      found.turn.market,
      out.callItems
    );
    return {
      done: true,
      note: `They are out of ${String(out.teams)} team${out.teams === 1 ? "" : "s"}, with ${String(out.items)} thing${out.items === 1 ? "" : "s"} they added. Say so in a line.${keptInStoreNote(store.kept.length)}`,
    };
  },
});

// The kit ----------------------------------------------------------------------------------------

const kitSchema = z.object({
  action: z.enum(["learn", "show"]).describe(teamKitWords.parameter("action")),
  team: teamField,
  path: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .optional()
    .describe(teamKitWords.parameter("path")),
  voice: z
    .string()
    .trim()
    .max(teamSettings.voiceChars)
    .optional()
    .describe(teamKitWords.parameter("voice")),
  forbidden: z
    .array(z.string().trim().min(1).max(160))
    .max(teamSettings.forbiddenItems)
    .optional()
    .describe(teamKitWords.parameter("forbidden")),
});

/** A deck or a Word file they sent, by its attached path, checked against the hash it carries. */
async function theirTemplate(context: Ctx, path: string) {
  const at = attachmentPath(path);
  if (!at) return undefined;
  const format = /\.pptx$/iu.test(at.name)
    ? "pptx"
    : /\.docx$/iu.test(at.name)
      ? "docx"
      : undefined;
  if (!format) return undefined;
  const sandbox = await context.getSandbox();
  const bytes = await Promise.resolve(
    sandbox.readBinaryFile({ path: at.path })
  ).catch(() => null);
  if (!bytes || sniffMedia(bytes).family !== "zip") return undefined;
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return hash === at.hash
    ? ({
        name: at.name,
        format,
        bytes: new Uint8Array(bytes),
        ref: hash,
      } as const)
    : undefined;
}

export const teamKit = registeredTool("tool/team-kit", {
  availableInSubagents: false,
  inputSchema: kitSchema,
  approval: slotApproval<z.infer<typeof kitSchema>>("team-kit", {
    always: true,
    ask: (input, notes) =>
      input.action === "show"
        ? `${notes} Show the team's brand kit?`.trim()
        : `${notes} Okay to make this file ${input.team ? `${input.team}'s` : "the team's"} brand kit? Everyone in the team gets its colours, fonts and logo on what I make them.`.trim(),
  }),
  async execute(input, context) {
    const who = whose(context);
    if (!who) return notHere;
    const { team, mine } = await teamMeant(who.userId, input.team);
    if (!team) return { done: false, note: whichTeamNote(mine) };
    if (input.action === "show") {
      const seen = await kitSeenBy(db, who.userId, team.id);
      if (!seen.kit)
        return { done: true, note: `${team.name} has no brand kit yet.` };
      const { kit } = seen.kit;
      return {
        done: true,
        kit: {
          colors: kit.colors,
          fonts: kit.fonts,
          logo: kit.logo !== undefined,
          template: kit.template?.name,
          changed: kit.fixes.map(
            (fix) => `${fix.slot}: #${fix.theirs} to #${fix.used}`
          ),
          voice: kit.voice,
          forbidden: kit.forbidden,
        },
        note: "Say it in two or three lines: its fonts, its main colours, and anything we changed and why.",
      };
    }
    if (team.role !== "admin") return { done: false, note: refusals.not_admin };
    if (!input.path) {
      return {
        done: false,
        note: "Ask them to send the team's deck or Word file, then call this with its path.",
      };
    }
    const file = await theirTemplate(context, input.path);
    if (!file) {
      return {
        done: false,
        note: "That is not a deck or Word file they sent here. Use its attached-file path exactly.",
      };
    }
    // The voice and the forbidden list are theirs only when they said them (TMK5).
    const bodies = await bodiesInContext(db, who.turn.conversationId);
    const own = bodies.map(ownWordsOfBody).filter((body) => body !== "");
    const notTheirs = [input.voice, ...(input.forbidden ?? [])].filter(
      (said): said is string => said !== undefined && !quotedFrom(said, own)
    );
    if (notTheirs.length > 0) {
      return {
        done: false,
        note: `These are not quoted from their own messages: ${notTheirs.map((said) => `"${said.slice(0, 60)}"`).join(", ")}. Quote their words exactly, or leave them out.`,
      };
    }
    const { stack, ctl } = await turnStack(context);
    const learned = await kitFromFile({
      document: stack.document,
      ctl: ctl(context.abortSignal),
      file,
      name: team.name,
      voice: input.voice,
      forbidden: input.forbidden,
    }).catch(() => ({ ok: false as const, why: "unreadable" as const }));
    if (!learned.ok) {
      return {
        done: false,
        note: "That file's theme could not be read: it needs its own colours and fonts (a deck or Word file saved from PowerPoint, Word, Google Slides or Docs). Nothing was changed.",
      };
    }
    const set = await setTeamKit(db, {
      teamId: team.id,
      userId: who.userId,
      kit: learned.kit,
      logo: learned.logo,
      baseTheme: learned.baseTheme,
      now: Date.now(),
      conversationId: who.turn.conversationId,
    });
    if (!set.ok) return { done: false, note: refusals[set.why] };
    return {
      done: true,
      fonts: learned.kit.fonts,
      logo: learned.logo !== undefined,
      changed: learned.kit.fixes.map(
        (fix) => `${fix.slot}: #${fix.theirs} to #${fix.used}, ${fix.why}`
      ),
      note: `${team.name}'s kit is set from ${file.name}. Say in one or two lines: its fonts, ${learned.logo ? "that its logo goes on every slide and page, " : "that no logo was found on its masters, "}and any colour we changed and why. Never call a changed colour the brand's own.`,
    };
  },
});

/** Offered where teams are on; leaving every team stays open to anyone, so nobody is stuck. */
export default defineDynamic((context) => {
  const found = buyerOf(context.session.auth);
  const on = found === undefined ? true : teamsOn(found.turn.market);
  return resolveModeTools(context, {
    interactive: on
      ? {
          "team-create": teamCreate,
          "team-invite": teamInvite,
          "team-join": teamJoin,
          "team-list": teamList,
          "team-leave": teamLeave,
          "team-disconnect": teamDisconnect,
          "team-kit": teamKit,
          "team-folder": teamFolder,
        }
      : { "team-disconnect": teamDisconnect },
  });
});
