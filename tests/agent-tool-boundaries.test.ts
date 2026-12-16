import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import rootAgent from "@agent/agent";
import { deployedBody } from "@config/prompts/seeds";

const rootTools = "agent/tools";
const rootMemory = "agent/memory/profile.ts";
const workerRoot = "agent/subagents/browser-agent";
const workerTools = `${workerRoot}/tools`;

function toolFiles(directory: string, root = directory): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) return toolFiles(path, root);
      return entry.name.endsWith(".ts") ? path.slice(root.length + 1) : [];
    })
    .toSorted();
}

describe("root and worker capability boundaries", () => {
  it("keeps root coordination separate from browser execution", () => {
    expect(rootAgent.defaultTools).toBe(false);
    expect(toolFiles(rootTools)).toEqual([
      // Follow, track, cancel, return and chase the refund of an order bought anywhere, from the
      // store's own mail; each cancel or return asked with its window and fee (field round 2, AST1).
      "after_sale.ts",
      // The AI apps connected to our MCP server: which, and disconnecting one with a yes (P3).
      "agent_apps.ts",
      "agent_bots.ts",
      // The agent's own address: forwarding, filing and a send with a yes (wave 4, C; AM1).
      "agent_email.ts",
      // Other AI agents over A2A: their address for agents, its requests, an answer, a block, and
      // finding and messaging an agent, each send with a yes (P4, P5).
      "agent_peers.ts",
      // The Mini App's one-time link, sent to the owner's own chat only (9D, AP3).
      "app.ts",
      // Appointments found, booked, moved and cancelled, each yes showing the price and the
      // policy; a health booking sends only what its form requires (field round 2, TAT1 to TAT6).
      "appointments.ts",
      // Their other apps through the catalogue: find one, connect it, read, and a change asked
      // every time (the apps round, CMCMPTOOLS6; DCAT1).
      "apps.ts",
      // Where they are, asked with the chat's own Share location button (wave 7, BD7).
      "ask_location.ts",
      "ask_question.ts",
      // Narration, a sound effect or music, or a cleaned recording, each labelled as AI (MNS1 to
      // MNS6).
      "audio_making.ts",
      // Automations built by talking, countdowns, place reminders and the weekly recap (8B, AT1).
      "automations.ts",
      "booking.ts",
      // Quotes, refunds, cancellations and orders chased with businesses, their own AI agent first,
      // then email; it sends nothing (agents round 2, AGR-s2-2).
      "business_errand.ts",
      "calendar.ts",
      "capabilities.ts",
      // The store's own photo of what they are choosing, fetched on our server (wave 3d, T).
      "cards.ts",
      // A bill in a photo, its sums done again in code from the lines read off it (wave 7, FI17).
      "check_bill.ts",
      // Circles with consent from both sides for each scope: care reminders, a scam check that
      // never says safe, "about" lines, a time between two of ours and a spend's second yes (9A,
      // CR1 to CR12).
      "circles.ts",
      "commitment.ts",
      "connections.ts",
      "contacts.ts",
      // HubSpot behind the crm port: reads, and each write asked naming the record (wave 7, WK1).
      "crm.ts",
      "documents.ts",
      // Google Docs, Sheets and Slides through drive.file, rows and words asked each time (9E, WA1).
      "drive.ts",
      // Their own photo edited, and marked as made by AI (wave 7, FI9).
      "edit_image.ts",
      // Errands by their #n, an offer of the model's own with [Yes] [No], and kept result sets
      // (wave 7, ER3, ER6 and ER9).
      "errands.ts",
      // A note to our team they were offered, sent only on their yes to its exact words, and
      // carried only while that offer stands (FBK5, FBK6).
      "feedback.ts",
      // Finding a time with someone, the circle first, then their own AI assistant, then email,
      // or free times for an agent's meeting request; it sends nothing (agents round 2, AGR-s1-2).
      "find_time.ts",
      // "Forget my login for X": a kept sign-in goes by the site they name (F50).
      "forget_login.ts",
      "github.ts",
      "gmail.ts",
      // Polls, splits, reminders and a private word in a group, for its owner only, and asking the
      // room from their own chat (wave 8, GR7 to GR15).
      "groups.ts",
      // The investor desk: a thesis, deal flow read deck by deck, portfolio updates, an LP note
      // and warm intros on 8A's chains (wave 8, IV4 to IV10).
      "investors.ts",
      // Linear and GitHub by a key on our own page, each comment asked (9E, WA8, WA9).
      "linear.ts",
      // The running job's own screen, sent now with Watch live where that is on (wave 6, SW7).
      "live_view.ts",
      // A video they sent looked at closely around up to four moments, each by its time (MVQ2).
      "look_at_video.ts",
      // One mail attachment's words, read only, for a job's worker alone, screened as mail and
      // kept as a connector read (OWN82).
      "mail_attachment.ts",
      // Their kept photos as a short labelled video with a narration, made in the code machine
      // (MMV3).
      "make_video.ts",
      // HubSpot marketing: lists, emails, campaigns and forms read in depth, and an email draft
      // that is never sent (B2HSM1 to B2HSM12, DMKT1 to DMKT9).
      "marketing.ts",
      // Granola's meeting notes, read only (9E, WA7).
      // A call filed to their team's Drive folder as one Doc and one tracker row, behind
      // `callDigests` (B10-7, RTP4; named in R3X3).
      "meeting_digest.ts",
      "meeting_notes.ts",
      // The memory and activity page, by a one-time link (wave 4, F; MS1).
      "memory_page.ts",
      // The money desk: its card, payees, invoices, a cancel asked naming the service, a price
      // watch after a purchase; nothing here moves money (9B, MO1 to MO11).
      "money.ts",
      // Watching a price, a reply, an event or a page, and only ever telling them (wave 4, E; MN1).
      "monitors.ts",
      // Notion pages through their own grant, an addition asked every time (wave 4, B; CN3).
      "notion.ts",
      // OneDrive's reads, for a job's worker alone, behind Microsoft's files (OWN68).
      "onedrive.ts",
      // Food, grocery and ride orders: a quote, one yes to its exact total, tracking and a cancel
      // with its fee (field round 2, ORT1 to ORT9).
      "orders.ts",
      // Outlook mail and calendar on Microsoft Graph, through the same door as Google (wave 4, B).
      "outlook.ts",
      // Rich hosted pages and their revocable share links (wave 4, A; HP1).
      "pages.ts",
      "pay.ts",
      "pay_mandates.ts",
      "pdf_form.ts",
      // People messaging: names, requests, groups and block; a line, things and taking them back,
      // each between two people who both said yes (PX, v0.19.0).
      "people-links.ts",
      "people-send.ts",
      "purchases.ts",
      "read_parked.ts",
      // A person's own kept code, run with no model in it after a yes bound to its bytes (HX80).
      "recipes.ts",
      "replies.ts",
      // What a connector leg found, kept only where its own reads showed it (wave 8, CH9).
      "report_findings.ts",
      // A routine's run ends on a typed outcome, and "no update" stays silent (wave 6, NL10).
      "report_outcome.ts",
      "reservations.ts",
      // An earlier version of a file made for them, sent back to them alone (F94, R18; CWS4).
      "restore_version.ts",
      "rights.ts",
      "run_browser.ts",
      // A code job's relay to the code agent, which only a code job's worker may call (HX40).
      "run_code.ts",
      "schedules.ts",
      // Their own direct chats searched, what is found read as data (wave 8, ID8).
      "search_messages.ts",
      // A reaction GIF by its vendor's own address, when they ask (MCH6).
      "send_reaction_gif.ts",
      "set_time_zone.ts",
      // "Show me this page": 1 to 3 phone-sized pictures of a public address, read once through
      // the gated browser port and closed, pressing nothing (wave 6, SW7).
      "show_page.ts",
      // The routes saved through sites for them, to see and delete in chat (REC5).
      "site_recipes.ts",
      // Slack channels through a user grant, a post asked every time (wave 4, B; CN6).
      "slack.ts",
      // A post on LinkedIn through its own API after a yes on its words; off until N21 (wave 8, IV11).
      "social.ts",
      // A job's count of their own records, its worker's alone (the fundamental-limits round, OWN2).
      "tally.ts",
      "tasks.ts",
      // Their own Google Tasks, a deletion asked naming the task (9E, WA6).
      "tasks_google.ts",
      // Teams and their shared brand kit, each member in on their own yes (field round 2, TMK1).
      "team.ts",
      // Microsoft Teams chats on the Microsoft sign-in: read, searched, and a post asked every
      // time (B2TEAMS1 to B2TEAMS10, DCHAT5 to DCHAT8).
      "teams.ts",
      // Seats held to the press that pays, bought on one yes to the seats, every fee and the total,
      // and the tickets in the chat (field round 2, TAT1, TAT2, TAT4).
      "tickets.ts",
      "time_at.ts",
      // A long recording they sent, heard with its times: a summary, action items, a transcript
      // (MTH1, MFI9).
      "transcribe_audio.ts",
      // A partner's flight or stay after it is booked: pay a hold, change, cancel or show its
      // receipt, each asked with the partner's terms (round 3b, WTP3).
      "travel_desk.ts",
      // The inbox card, drafts in their own voice and LinkedIn's own mail (wave 7, WK3 to WK7).
      "triage.ts",
      // A trip from a ticket, its pinned itinerary, a faster status check on their yes, a pick of
      // other flights booked only to the step before payment, and its expenses' workbook (9C, TR1
      // to TR11).
      "trips.ts",
      // A one-time link to send a file too big for the chat into a code job (HX19).
      "upload_link.ts",
      "vault.ts",
      // Their own say on spoken replies (wave 4, D; VR1).
      "voice_replies.ts",
      // The weather from a forecast source, rain hour by hour (the acceptance run, SXS2-7).
      "weather.ts",
      "web_fetch.ts",
      "web_search.ts",
      // A job's arithmetic over what it read, worked out by our code (OWN58).
      "work_out.ts",
      // Their files across every chat of theirs, metadata only (HX164).
      "workspace_files.ts",
    ]);
    expect(existsSync(`${rootTools}/sendMessage.ts`)).toBe(false);
    // Eve's built-in `eve__task_cancel` replaces the authored cancel tool.
    expect(existsSync(`${rootTools}/task_cancel.ts`)).toBe(false);
    expect(existsSync("agent/extensions/kernel/extension.ts")).toBe(false);
    expect(existsSync("agent/extensions/kernel/connections/browser.ts")).toBe(
      false
    );
    expect(existsSync("agent/skills/browser-execution/SKILL.md")).toBe(false);
    const rootInstructions = deployedBody("instruction/role.root");
    expect(rootInstructions).toContain(
      "Use `web_search` for current facts, `web_fetch` for a known address"
    );
    // Slow work goes through `start_task`, which says so in its own description: the words of its
    // seed since lane P's step P3b (SXS2-P3b-1), which `tasks.ts` takes by the seed's id.
    expect(readFileSync(`${rootTools}/tasks.ts`, "utf8")).toContain(
      'toolWords("tool/start-task")'
    );
    expect(readFileSync("config/prompts/tool/start-task.md", "utf8")).toContain(
      "Start work of more than a few seconds in the background"
    );
    expect(rootInstructions).not.toContain("run_browser");
  });

  it("keeps durable memory scoped to the authenticated root user", () => {
    const memory = readFileSync(rootMemory, "utf8");

    // eve's memory definition, its description from its seed (registry batch 3).
    expect(memory).toContain('registeredMemory("memory/profile", {');
    expect(memory).toContain("scope: resolveProfileMemoryScope");
  });

  it("gives worker the browser and opaque-vault tools without messaging", () => {
    expect(toolFiles(workerTools)).toEqual([
      "bash.ts",
      "browser_act.ts",
      "browser_snapshot.ts",
      "capture_browser_image.ts",
      "computer_action.ts",
      "download_file.ts",
      // Eve gives every agent `edit_file` since rc.4, and a dynamic subagent switches it off here.
      "edit_file.ts",
      "fill_code_from_vault.ts",
      "fill_from_link.ts",
      "fill_from_vault.ts",
      // Made-up stand-ins to reach a booking's total before their details go in (WQ3).
      "fill_stand_ins.ts",
      // Australia's own "finish on your phone" card, behind the money last mile (FS7).
      "hand_cart_over.ts",
      // The live view (decision BW11): the browser to the person, through the port.
      "hand_to_person.ts",
      "hand_upi_to_app.ts",
      "list_vault.ts",
      "manage_browsers.ts",
      "personal_info.ts",
      "read_file.ts",
      // The options a results page shows, kept as far as its readings show them (RV3).
      "report_options.ts",
      // The photo the page in front of the browser names for itself (wave 3d, T).
      "send_page_photo.ts",
      "share_details.ts",
      // A saved route through a site, replayed through the port, never pressing a commit (REC4).
      "site_recipe.ts",
      "upload_file.ts",
      "web_fetch.ts",
      "web_search.ts",
      "write_file.ts",
    ]);
    expect(existsSync(`${workerRoot}/tools/sendMessage.ts`)).toBe(false);
    expect(existsSync(`${workerRoot}/tools/request_vault_setup.ts`)).toBe(
      false
    );
    expect(existsSync(`${workerTools}/ask_question.ts`)).toBe(false);
    expect(readFileSync(`${workerTools}/personal_info.ts`, "utf8")).toContain(
      "disableTool()"
    );
    // Skills load through Eve's built-in `eve__skill`, not an authored tool.
    expect(existsSync(`${workerTools}/load_skill.ts`)).toBe(false);
    for (const tool of [
      "bash",
      "edit_file",
      "read_file",
      "web_fetch",
      "web_search",
      "write_file",
    ]) {
      expect(readFileSync(`${workerTools}/${tool}.ts`, "utf8")).toContain(
        "disableTool()"
      );
    }
    expect(existsSync(`${workerRoot}/extensions/kernel/extension.ts`)).toBe(
      false
    );
    expect(readFileSync("package.json", "utf8")).not.toContain(
      "@onkernel/eve-extension"
    );
    // Every browser tool reaches the browser through the port, for a browser this worker owns:
    // through `standingBrowser` (BW40), which takes the owning check (`ownedBrowser`) first and then
    // where the browser stands, for the session the call names. No tool calls `ownedBrowser` around
    // it, and every call of it passes the call's own context.
    const aroundTheCheck: string[] = [];
    for (const file of toolFiles(workerTools)) {
      const source = readFileSync(`${workerTools}/${file}`, "utf8");
      if (/\bownedBrowser\(/u.test(source)) aroundTheCheck.push(file);
      for (const call of source.match(/\bstandingBrowser\([^)]*\)/gu) ?? []) {
        if (
          !/^standingBrowser\(\s*context,\s*(?:input\.session_id|input\.browserSessionId|sessionId)\s*\)$/u.test(
            call
          )
        ) {
          aroundTheCheck.push(`${file}: ${call}`);
        }
      }
    }
    expect(aroundTheCheck).toEqual([]);
    expect(readFileSync(`${workerRoot}/lib/standing.ts`, "utf8")).toMatch(
      /export async function standingBrowser\([^)]*\)[^{]*\{\s*const opened = await ownedBrowser\(context, sessionId\);/u
    );
    for (const tool of [
      "browser_act",
      "browser_snapshot",
      "capture_browser_image",
      "computer_action",
      "fill_stand_ins",
      "send_page_photo",
      "share_details",
      "site_recipe",
    ]) {
      const source = readFileSync(`${workerTools}/${tool}.ts`, "utf8");
      expect(source).toContain("registeredTool(");
      expect(source).not.toContain("defineDynamic(");
      expect(source).toMatch(
        /standingBrowser\(\s*context,\s*input\.session_id\s*\)/u
      );
    }
    expect(readFileSync(`${workerTools}/manage_browsers.ts`, "utf8")).toContain(
      "workerBrowser(context)"
    );
    expect(existsSync(`${workerRoot}/hooks/session-owner.ts`)).toBe(true);
    expect(existsSync(`${workerRoot}/skills/browser-execution/SKILL.md`)).toBe(
      false
    );
    const workerInstructions = deployedBody("agent/browser.instructions");
    expect(workerInstructions).not.toContain("`inspect_autofill`");
    expect(workerInstructions).not.toContain("`final_output`");
    expect(workerInstructions).toContain(
      "structured completion tool Eve supplies"
    );
    expect(workerInstructions).toContain(
      "Never use the browser for general web search"
    );
    expect(workerInstructions).toContain(
      "A named vertical search or booking product"
    );
    expect(workerInstructions).toContain("such as Google Flights");
    expect(workerInstructions).toContain("Work from the page's structure");
    expect(workerInstructions).toContain("There is no tool that runs a script");
    expect(workerInstructions).not.toContain("playwright_execute");
    expect(existsSync(`${workerRoot}/lib/browser-contract.ts`)).toBe(false);
    expect(existsSync(`${workerRoot}/lib/browser-runtime.ts`)).toBe(false);
    expect(existsSync(`${workerRoot}/lib/owned-browser.ts`)).toBe(true);

    // No tool builds a vendor client: the browser is behind BrowserPort, in adapters/browser/.
    for (const file of toolFiles(workerTools)) {
      expect(readFileSync(`${workerTools}/${file}`, "utf8")).not.toMatch(
        /new Kernel\(|@onkernel|playwright/u
      );
    }
    expect(existsSync(`${workerRoot}/lib/kernel.ts`)).toBe(false);
    expect(readFileSync(`${workerTools}/fill_from_vault.ts`, "utf8")).toContain(
      'from "../lib/autofill/native"'
    );
  });

  it("requires structured completion for initial and resumed worker calls", () => {
    const workerCoordination = deployedBody("instruction/worker-coordination");
    const workerConfig = readFileSync(`${workerRoot}/agent.ts`, "utf8");

    expect(workerCoordination).toContain(
      "tool supplies the required structured completion schema"
    );
    expect(workerCoordination).toContain(
      "including when passing an existing `taskId`"
    );
    expect(workerCoordination).toContain(
      "using the completion tool Eve supplies"
    );
    expect(workerConfig).toContain("tool: false");
    expect(workerConfig).not.toContain("outputSchema:");
  });
});
