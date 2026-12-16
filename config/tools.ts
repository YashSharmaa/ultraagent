/**
 * The tools table, kept beside `config/control-plane.ts` so that file stays under its cap (IX5,
 * WX2). Every model-facing tool is listed here with its effect class and slots; a tool not
 * listed is not offered at all.
 */
import { automationTools } from "./automations";
import { circleTools } from "./circles";
import { mcpTools } from "./mcp";
import { moneyTools } from "./money";
import { monitorTools } from "./monitors";
import { tripTools } from "./trips";
import { workAppTools } from "./work-apps";

/**
 * What each model-facing tool needs. A tool with a port is offered only where that port
 * has an adapter the market may use, so `pnpm ctl set adapters.brave.enabled false` and
 * its siblings reach the request itself. A tool not listed here is not offered at all.
 * A name ending in `*` covers every tool with that prefix.
 */
export const tools = {
  web_search: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "search",
  },
  web_fetch: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "page-read",
    slots: { url: "url" },
  },
  // The store's own photo, read under web_fetch's gate and fetched on our server (CT1).
  show_photo: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "page-read",
    slots: { url: "url" },
  },
  run_browser: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "browser",
  },
  // The weather from a forecast source, on the coordinator (SXS2-7): written in code from its
  // numbers, the place in the words the turn gave, so no third party's words reach a model.
  weather: { effectClass: "read", reads: "own", port: "weather" },
  // A public page in a browser of ours at a phone's size, pictured and closed, read under
  // web_fetch's gate (decision SW7).
  show_page: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    slots: { url: "url" },
  },
  // The running browser job's screen now, with a watch link where watching is on (SW7, SW3).
  share_live_view: { effectClass: "read", reads: "own", port: "browser" },

  // Background work. Starting it spends money and can be stopped, and only a coordinator can.
  start_task: { effectClass: "reversible", reads: "own", slots: {} },
  // A running job's new direction is words, judged as words on a turn that read something (SAF22).
  adjust_task: {
    effectClass: "reversible",
    reads: "own",
    slots: { change: "words" },
  },
  // A stop asks on a turn that read something, unless their words say it (`endingApproval`, SAF20).
  cancel_task: { effectClass: "reversible", reads: "own", slots: {} },
  // Their words to a job's question (LM9). Never a yes to a press that commits: that is theirs.
  answer_task: { effectClass: "reversible", reads: "own", slots: {} },
  // Errands by their #n (ER3): pause, resume, cancel or keep going, each the person's own word,
  // asked on a turn that read something unless their words say it (`endingApproval`, SAF20).
  errand_control: { effectClass: "reversible", reads: "own", slots: {} },
  // An offer a reply makes, kept as data (ER6). It does nothing by itself: a yes brings the turn
  // back to the tool it names, which asks as that tool always does.
  offer_next: { effectClass: "reversible", reads: "own", slots: {} },
  // Feedback from the chat (FBK3 to FBK6). Its offer is `offer_next`'s, whose draft is scrubbed in
  // code and read by the decision layer before it is kept or shown. The store always asks, with the
  // exact words, and stores those words alone, tied to nobody; nothing can take it back, since
  // nothing ties it to them (FBK8). Its description is registry-ready, moving in batch 4a (FBK14).
  send_feedback: {
    effectClass: "irreversible",
    reads: "own",
    slots: { words: "words" },
  },
  // A chain of typed steps (8A, CH2): said back in fixed words with [Start], and nothing runs
  // before that yes; a change says it back again and asks again. Neither does anything itself.
  plan_errand: { effectClass: "reversible", reads: "own", slots: {} },
  errand_update: { effectClass: "reversible", reads: "own", slots: {} },
  // What their finished errands kept: their own picks and pages (ER9).
  kept_results: { effectClass: "read", reads: "outside", screenAs: "web_page" },
  // Their own earlier messages, from every chat of theirs they linked, never a group's (ID8).
  search_messages: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // How a worker hands back what it found. It reaches nothing outside this deployment.
  finish_task: { effectClass: "read", reads: "own" },
  // How a routine's run ends, typed, so "nothing changed" is silence in code (NL10). It writes
  // only the run's own note for its next run, and reaches nothing outside this deployment.
  report_outcome: { effectClass: "read", reads: "own" },
  // The rest of a long tool result, from what the session already holds (contract 12, row 17).
  read_parked: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },

  // A file, a page or a picture, made for them and sent only to them. Nothing in one can run,
  // and a worker's goes out with its result. A picture is off wherever `imageGeneration` is.
  // No slot of its own asks (F2X4): `save_to` is followed only when the person wrote that very link
  // themselves this session, which the tool checks against their own words (DFO2), and `team` only
  // picks which of their own teams' kits to draw in (TMK7). Neither sends anything to anyone.
  // From their bank or card export, its result names each payee and service as the export wrote
  // them, and the start of the file read back (SCV-PV19), so it reads as the file they sent.
  make_document: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "document",
    slots: {},
  },
  // A Word, Excel or PowerPoint file they sent, changed and sent back to them alone; theirs stays
  // as it was (8G, MOF3).
  edit_document: {
    effectClass: "reversible",
    reads: "own",
    port: "document",
    slots: {},
  },
  // An earlier version of a file made for them, sent back to them alone exactly as it was, as the
  // file's next version: nothing is deleted, and no machine is woken (F94, R18; decision CWS4).
  // Its result names the file, whose name can be a sent file's own (edit_document keeps it, as a
  // code job's file can), as drive-export's names are (SCV-PV19).
  restore_version: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "document",
    slots: {},
  },
  make_page: {
    effectClass: "reversible",
    reads: "own",
    port: "document",
    slots: {},
  },
  // A PDF form they sent, filled with their saved details after every field is read back to them
  // in the question; the filled file goes only to them (decision FN9, GAP-36). Its result names the
  // fields left for them by the form's own labels, as its maker wrote them (SCY2).
  fill_pdf_form: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "document",
    slots: {},
  },
  // A share link to their own page, asked every time; stopping one only takes it back (HP6).
  share_page: {
    effectClass: "irreversible",
    reads: "own",
    port: "document",
    slots: {},
  },
  stop_sharing_page: { effectClass: "reversible", reads: "own", slots: {} },
  make_image: {
    effectClass: "reversible",
    reads: "own",
    port: "image",
    feature: "imageGeneration",
    slots: {},
  },
  // A photo they sent, changed as they asked and marked as made with AI (decision FI9).
  edit_image: {
    effectClass: "reversible",
    reads: "own",
    port: "image",
    feature: "imageEdits",
    slots: {},
  },
  // A picture made in this chat, sent to the person again as it is, or to their own store when
  // they ask (W18, ruling R5): to them alone, so `slots` is empty. No port: nothing is drawn.
  send_picture: {
    effectClass: "reversible",
    reads: "own",
    feature: "imageGeneration",
    slots: {},
  },
  // The files-and-media round (MFI1). Each sends one file to the person alone and changes nothing
  // else, as make_image does, so no argument can reach anyone and `slots` is empty.
  // A reaction GIF, made in the code machine first wherever `madeGifs` is on, else by a library's
  // own address (AF3, PXG2; MCH6, MCH7), to the person alone, so `slots` stays empty. No `port` and
  // no `feature`: `reactionGifs` gates the library's port alone, and on the row it took the tool
  // off where only the made path answers (seams-1), as the port did while no key was set (PXG5).
  send_reaction_gif: {
    effectClass: "reversible",
    reads: "own",
    slots: {},
  },
  // A recording they sent, kept for code, heard with its times: a summary, action items at their
  // [mm:ss] and transcript files (MTH1 to MTH7).
  transcribe_audio: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "voice",
    feature: "timedTranscripts",
    slots: {},
  },
  // A kept video looked at: its index (stills by length, timed words) or sharp stills around up
  // to four moments, each named by its own time (MVQ1 to MVQ6).
  look_at_video: {
    effectClass: "read",
    reads: "outside",
    screenAs: "image_text",
    port: "media",
    feature: "videoUnderstanding",
  },
  // A narration, a sound effect or music, or a cleaned recording, made and sent as a track, each
  // labelled as made by AI (MNS1 to MNS6).
  make_audio: {
    effectClass: "reversible",
    reads: "own",
    port: "voice",
    feature: "narration",
    slots: {},
  },
  make_sound: {
    effectClass: "reversible",
    reads: "own",
    port: "sound",
    feature: "soundMaking",
    slots: {},
  },
  clean_audio: {
    effectClass: "reversible",
    reads: "own",
    port: "sound",
    feature: "audioCleanup",
    slots: {},
  },
  // Their kept photos as a short vertical video with a narration, captions and the AI label, made
  // in the code machine with its network denied and looked at before it is sent (MMV1 to MMV3).
  // No port on the row, as recipes-run: only the code agent's tools and `run_code` name the
  // compute port (AD9), and the machine is reached through the gated port on every call (MFI4).
  make_video: {
    effectClass: "reversible",
    reads: "own",
    feature: "videoMaking",
    slots: {},
  },

  // Their clock, which reaches nothing outside this deployment. Neither ever asks anyone.
  time_at: { effectClass: "read", reads: "own" },
  // The capability guide and its three tries, from what the market serves (wave 3b, D).
  what_i_can_do: { effectClass: "read", reads: "own" },
  // A bill's sums from a photo, redone in code on what was read off it (FI17). Reaches nothing.
  check_bill: { effectClass: "read", reads: "own" },
  // Held in code to what they typed, or a place they shared.
  set_time_zone: { effectClass: "reversible", reads: "own", slots: {} },
  voice_replies: { effectClass: "reversible", reads: "own", slots: {} },

  "gmail-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  "gmail-read-thread": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  // One mail attachment's words, for a job's worker (OWN82): someone else's words, screened as mail.
  "mail-attachment-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  "gmail-update": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    slots: { messageIds: "id" },
  },
  // Outside since SCV-PV21: since v0.33.8 its result can carry an errand's provisional reading,
  // written by a model from search results websites wrote, and the hit's own address.
  "gmail-send": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "web_page",
    port: "mail",
    slots: { to: "recipient", cc: "recipient", bcc: "recipient" },
  },
  // Saved in their own drafts, where it waits for them. It reaches nobody.
  "gmail-draft": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    slots: { to: "recipient", cc: "recipient", bcc: "recipient" },
  },
  // A read that asks every time, because a code is how someone else gets into an account.
  "gmail-read-code": { effectClass: "read", reads: "own", port: "mail" },
  "calendar-list-events": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "calendar",
  },
  // Free and busy times only, from the calendar's free-busy answer: a block's start and end and the
  // calendar asked of, never an event's words (SCX1, read in both adapters' `freeBusy`).
  "calendar-check-availability": {
    effectClass: "read",
    reads: "own",
    port: "calendar",
  },
  // Times across people and zones (7G): only reads, and the invite goes through its own yes. Its
  // slots are worked out from free-busy times and the names and zones the ask gave (SCX1).
  "calendar-find-times": {
    effectClass: "read",
    reads: "own",
    port: "calendar",
  },
  "calendar-create-event": {
    effectClass: "irreversible",
    reads: "own",
    port: "calendar",
    slots: { attendees: "recipient", start: "date" },
  },
  // Its result is the event as the calendar now holds it, its organiser's title and notes too
  // (SCX1), as calendar-list-events reads them.
  "calendar-update-event": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "calendar",
    slots: {
      eventId: "id",
      attendees: "recipient",
      start: "date",
      end: "date",
    },
  },
  "calendar-delete-event": {
    effectClass: "irreversible",
    reads: "own",
    port: "calendar",
    slots: { eventId: "id" },
  },
  "contacts-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "contacts",
  },
  // The agent's own address (decisions AM1 to AM8). Making it and listing their own addresses
  // reach nobody. A send always asks, with the exact recipients and words, and is never an advert.
  "agent-email-address": {
    effectClass: "reversible",
    reads: "own",
    port: "agent-mail",
    feature: "agentEmail",
    slots: {},
  },
  // A change of the address's handle, which they ask for in their own words (AMH3): asked with the
  // address shown on a turn that has read anything, and the old one keeps receiving for 30 days.
  // Own (SCV-PV20): its result is their own address and the forms of the name they signed up with
  // (each read by `handleChoicesOf`), dates, booleans and fixed copy, never anyone else's words.
  "agent-email-handle": {
    effectClass: "reversible",
    reads: "own",
    port: "agent-mail",
    feature: "agentEmail",
    slots: { handle: "words" },
  },
  // One of their own addresses (EMC14): what they forward from it is filed, and what they write
  // from it is a message from them, answered by email back to it, so it always asks in their chat.
  "agent-email-allow": {
    effectClass: "reversible",
    reads: "own",
    port: "agent-mail",
    feature: "agentEmail",
    slots: { address: "recipient" },
  },
  "agent-email-remove": {
    effectClass: "reversible",
    reads: "own",
    port: "agent-mail",
    feature: "agentEmail",
    slots: { address: "recipient" },
  },
  "agent-email-send": {
    effectClass: "irreversible",
    reads: "own",
    port: "agent-mail",
    feature: "agentEmail",
    slots: { to: "recipient", subject: "words", body: "words" },
  },
  // What was filed from forwarded mail. Someone else's words, so reading it marks the turn.
  "filed-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "agentEmail",
  },
  "filed-delete": {
    effectClass: "reversible",
    reads: "own",
    feature: "agentEmail",
    slots: { id: "id" },
  },
  // Sends the person a link of their own, and reads nothing.
  "google-connect": {
    effectClass: "reversible",
    reads: "own",
    port: "connector",
    slots: {},
  },
  // Takes the grant back at Google and deletes what was kept of it here.
  "google-disconnect": {
    effectClass: "reversible",
    reads: "own",
    port: "connector",
    slots: {},
  },
  // Outlook, Slack and Notion: the same one-time link, by provider, each off where its feature
  // is off. Disconnecting deletes what was kept here and takes it back where the vendor allows.
  // Where ours is not set up, its note names the apps that stand in by the catalogue's own names,
  // as app-find reads them (SCV-PV19).
  "connect-account": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "connector",
    slots: {},
  },
  "disconnect-account": {
    effectClass: "reversible",
    reads: "own",
    port: "connector",
    slots: {},
  },
  // Outlook mail and calendar, as Gmail and Google Calendar are, on a Microsoft account.
  "outlook-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    feature: "outlookConnector",
  },
  "outlook-read-thread": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    feature: "outlookConnector",
  },
  "outlook-update": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    feature: "outlookConnector",
    slots: { messageIds: "id" },
  },
  "outlook-draft": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    feature: "outlookConnector",
    slots: { to: "recipient", cc: "recipient", bcc: "recipient" },
  },
  "outlook-send": {
    effectClass: "irreversible",
    reads: "own",
    port: "mail",
    feature: "outlookConnector",
    slots: { to: "recipient", cc: "recipient", bcc: "recipient" },
  },

  "outlook-calendar-list-events": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "calendar",
    feature: "outlookConnector",
  },
  "outlook-calendar-check-availability": {
    effectClass: "read",
    reads: "own",
    port: "calendar",
    feature: "outlookConnector",
  },
  "outlook-calendar-find-times": {
    effectClass: "read",
    reads: "own",
    port: "calendar",
    feature: "outlookConnector",
  },
  "outlook-calendar-create-event": {
    effectClass: "irreversible",
    reads: "own",
    port: "calendar",
    feature: "outlookConnector",
    slots: { attendees: "recipient", start: "date" },
  },
  "outlook-calendar-update-event": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "calendar",
    feature: "outlookConnector",
    slots: {
      eventId: "id",
      attendees: "recipient",
      start: "date",
      end: "date",
    },
  },
  "outlook-calendar-delete-event": {
    effectClass: "irreversible",
    reads: "own",
    port: "calendar",
    feature: "outlookConnector",
    slots: { eventId: "id" },
  },
  // Slack: read a channel or a direct message on demand, and post a reply only with their yes
  // to its exact words, where it goes and which thread.
  "slack-conversations": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "slackConnector",
  },
  "slack-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "slackConnector",
  },
  "slack-post": {
    effectClass: "irreversible",
    reads: "own",
    port: "team-chat",
    feature: "slackConnector",
    slots: { conversationId: "recipient", threadId: "id", text: "words" },
  },
  // Slack in depth (DCHAT3): a search across their messages and what names them, a read.
  "slack-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "slackConnector",
  },
  // Microsoft Teams on the Microsoft sign-in (B2TEAMS1): chats read, channels listed, and a post
  // in a chat or a channel asked about every time, bound to the place, the thread and the words.
  "teams-conversations": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "microsoftTeamsConnector",
  },
  "teams-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "microsoftTeamsConnector",
  },
  "teams-post": {
    effectClass: "irreversible",
    reads: "own",
    port: "team-chat",
    feature: "microsoftTeamsConnector",
    slots: { conversationId: "recipient", threadId: "id", text: "words" },
  },
  // Teams in depth (DCHAT6): a search of their chats for words, what names them and what they
  // have not read, a read.
  "teams-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "team-chat",
    feature: "microsoftTeamsConnector",
  },
  // Their other apps through the catalogue (the apps round, CMCMPTOOLS1 onward): finding one,
  // a link to connect it, a read only on positive proof, and every other action asked every time
  // with every value shown. Any value in a change's arguments may name who it reaches, so all of
  // them are judged as a recipient; each must be theirs or an id a read of that app handed over.
  // The catalogue's names and summaries of apps and their actions are the vendor's words (SCX1).
  "app-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "apps",
    feature: "appCatalogue",
  },
  "app-connect": {
    effectClass: "reversible",
    reads: "own",
    port: "apps",
    feature: "appCatalogue",
    slots: {},
  },
  "app-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "apps",
    feature: "appCatalogue",
  },
  "app-do": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "apps",
    feature: "appCatalogue",
    slots: { app: "id", action: "id", version: "id", arguments: "recipient" },
  },
  // Notion: find and read the pages they shared, and add to the end of one with their yes.
  // Others in their workspace may see it, so it is on the record as a post is.
  "notion-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "notes",
    feature: "notionConnector",
  },
  "notion-read-page": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "notes",
    feature: "notionConnector",
  },
  "notion-append": {
    effectClass: "irreversible",
    reads: "own",
    port: "notes",
    feature: "notionConnector",
    slots: { pageId: "id", paragraphs: "words" },
  },
  // Their CRM behind the crm port, HubSpot (7G), Attio and Affinity (8G): read on demand, and a
  // change, a note, a task or a new contact only after one yes naming the record as the CRM names
  // it and the exact words. Each CRM's adapter declares its own feature, so the port decides.
  "crm-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "crm",
  },
  "crm-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "crm",
  },
  "crm-quiet-deals": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "crm",
  },
  // Each hands back the record as the CRM holds it (crm-create-contact the one it already held by
  // that email), whoever else wrote its fields (SCX1), as crm-read does.
  "crm-update": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "crm",
    slots: { id: "id", changes: "words", note: "words", tasks: "words" },
  },
  "crm-create-contact": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "crm",
    slots: {
      email: "recipient",
      firstName: "words",
      lastName: "words",
      company: "words",
      title: "words",
    },
  },
  // HubSpot's marketing on the same sign-in (B2HSM): lists, emails with their stats, campaigns,
  // forms and submissions read on demand, and an email draft made only after one yes to its exact
  // name, subject, words and list. Nothing is ever sent, scheduled or published: they send it.
  "marketing-report": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "marketing",
    feature: "hubspotMarketing",
  },
  "marketing-email-draft": {
    effectClass: "irreversible",
    reads: "own",
    port: "marketing",
    feature: "hubspotMarketing",
    slots: {
      name: "words",
      subject: "words",
      body: "words",
      listId: "recipient",
    },
  },
  // The work desk's mail (7G): one card of what needs them, a row archived or reminded from it,
  // replies drafted in their own voice into their Drafts, and drafts sent after one yes that
  // lists every recipient and the exact words. How they write is learnt only after a yes.
  "inbox-triage": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  // Off a sender's list by its own headers, Gmail or Outlook (FJ3): reaches the sender and cannot
  // be undone, so it asks every time, once for the batch, naming the senders.
  "mail-unsubscribe": {
    effectClass: "irreversible",
    reads: "own",
    port: "mail",
    slots: { messageIds: "id" },
  },
  // Its result names the row's sender as their mail does (SCX1).
  "inbox-act": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    slots: { row: "id" },
  },
  // A reply's draft carries its thread's subject, a sender's words (SCX1).
  "mail-draft-reply": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    slots: { to: "recipient", cc: "recipient", threadId: "id" },
  },
  "mail-drafts-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
  },
  // Each result names its draft's recipients, the address a thread's sender wrote from where the
  // draft answers one (SCV-PV19), as mail-drafts-list does.
  "mail-send-drafts": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    slots: { drafts: "id" },
  },
  "style-note-learn": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    slots: {},
  },
  "style-note": { effectClass: "reversible", reads: "own", slots: {} },
  "style-note-change": {
    effectClass: "reversible",
    reads: "own",
    slots: { asked: "words" },
  },
  // LinkedIn only through its own notification mail in their mailbox (N21): never a page.
  "linkedin-mail": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  // The investor desk (8G): a thesis and a portfolio they keep, deal flow read deck by deck against
  // the thesis, portfolio updates chased and put in a sheet, an LP note drafted, and warm intros
  // found and asked for on 8A's chains. Drafts wait for `mail-send-drafts`; a chain's sends ask.
  "thesis-set": {
    effectClass: "reversible",
    reads: "own",
    feature: "investorDesk",
    slots: {},
  },
  "thesis-show": { effectClass: "read", reads: "own", feature: "investorDesk" },
  "thesis-forget": {
    effectClass: "reversible",
    reads: "own",
    feature: "investorDesk",
    slots: {},
  },
  "deal-flow-triage": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    feature: "investorDesk",
  },
  "deal-flow-rerank": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "investorDesk",
  },
  "deal-flow-stop": {
    effectClass: "reversible",
    reads: "own",
    feature: "investorDesk",
    slots: {},
  },
  // Rows of their own card, answered at the address its deck came from: nothing a model chose. Its
  // result names each deck's company as the founder's deck does (SCX1).
  "deal-flow-draft": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "mail",
    feature: "investorDesk",
    slots: {},
  },
  "portfolio-set": {
    effectClass: "reversible",
    reads: "own",
    feature: "investorDesk",
    slots: { companies: "words" },
  },
  "portfolio-chase": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    feature: "investorDesk",
  },
  "portfolio-nudge": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    feature: "investorDesk",
    slots: {},
  },
  "portfolio-sheet": {
    effectClass: "reversible",
    reads: "own",
    port: "document",
    feature: "investorDesk",
    slots: {},
  },
  "lp-note-draft": {
    effectClass: "reversible",
    reads: "own",
    port: "document",
    feature: "investorDesk",
    slots: { news: "url", moves: "words" },
  },
  "intro-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
    feature: "investorDesk",
  },
  // A chain is planned, and nothing goes: its [Start] and each send's own yes show who and what.
  "intro-ask": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    feature: "investorDesk",
    slots: {},
  },
  "intro-make": {
    effectClass: "reversible",
    reads: "own",
    port: "mail",
    feature: "investorDesk",
    slots: {},
  },
  // LinkedIn's official API (N21 not confirmed): off at every status until the founders confirm.
  "linkedin-post": {
    effectClass: "irreversible",
    reads: "own",
    port: "social",
    feature: "linkedinConnector",
    slots: { text: "words" },
  },
  // Replying in someone's own Telegram Business chats. The chats are theirs to choose, and each
  // reply asks with its exact words. Words with no channel to send them go back as a link.
  "on-behalf-chats": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  "on-behalf-choose": {
    effectClass: "reversible",
    reads: "own",
    slots: { chatIds: "id" },
  },
  "on-behalf-reply": {
    effectClass: "irreversible",
    reads: "own",
    slots: { chatId: "recipient", text: "words" },
  },
  "reply-link": { effectClass: "read", reads: "own" },

  // A reminder goes out through the one path that starts a conversation. See `core/proactive`.
  "schedules-create": {
    effectClass: "reversible",
    reads: "own",
    slots: { prompt: "words", say: "words", timing: "date" },
  },
  "schedules-list": { effectClass: "read", reads: "own" },
  "schedules-update": {
    effectClass: "reversible",
    reads: "own",
    slots: { prompt: "words", say: "words", timing: "date" },
  },
  "schedules-answer": {
    effectClass: "reversible",
    reads: "own",
    slots: { answer: "words" },
  },
  ...monitorTools,
  ...workAppTools,
  // A vetted MCP server's tools, `<server>__<tool>`, with our effect class (HX87, AGB-p1-p2-1).
  ...mcpTools,
  // Automations built by talking, countdowns, place reminders and the weekly recap (8B).
  ...automationTools,
  // The money desk: the weekly card, payees, invoices, chasers, subscriptions (9B, MO1).
  ...moneyTools,
  // Circles and care: consent from both sides for each line, find a time, simple mode, care
  // reminders, "about" lines, scam checks and two-person approvals (9A, CR1).
  ...circleTools,
  // Teams and shared brand kits (field round 2, B9; TMK1 to TMK12). Behind `teamsConnector`,
  // apart from leaving every team, which nobody is ever kept from.
  "team-create": {
    effectClass: "reversible",
    reads: "own",
    feature: "teamsConnector",
    slots: { name: "words" },
  },
  // A code made for them to pass on themselves; nothing is sent to anyone. Its result, as every
  // team tool's below that names a team, carries a team's name as whoever made it wrote it, and
  // team-list what other members added, so each reads another person's words (SCX1).
  "team-invite": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
    slots: { team: "words" },
  },
  // Their own yes, in their own chat, to a code they were sent (TMK6).
  "team-join": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
    slots: { code: "id" },
  },
  "team-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
  },
  // What they added goes with them, at once (TMK9).
  "team-leave": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
    slots: { team: "words" },
  },
  "team-disconnect": { effectClass: "irreversible", reads: "own", slots: {} },
  // A file they sent becomes the team's kit; voice and forbidden items are quoted from them (TMK5).
  // Shown, the kit is as an admin set it, who may be someone else (SCX1).
  "team-kit": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
    slots: { team: "words", path: "id", voice: "words", forbidden: "words" },
  },
  // An admin's own Drive folder link becomes the team folder, through B5's links and Picker (WCF7).
  "team-folder": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "teamsConnector",
    slots: { team: "words", link: "url" },
  },
  // A call filed to their team: one Doc in the team folder and one tracker row, both read back
  // before they are told (B10, CDT1 to CDT8; RTP3 to RTP5). Behind `callDigests`. Named for the
  // meeting, never "call", which the no-voice-calls control refuses in any tool's name (R3X3).
  // Its result names the team as its maker wrote it (SCX1).
  "meeting-digest": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "person_message",
    port: "files",
    feature: "callDigests",
    slots: {
      provider: "id",
      noteId: "id",
      account: "words",
      stage: "words",
      owner: "words",
      nextStep: "words",
      layout: "id",
      team: "words",
    },
  },
  // The trip copilot: a trip from a ticket, its status on the day, leaving, receipts and its
  // group (9C, TR1).
  ...tripTools,

  // The vault fills pages in the browser, so where no browser may run it has nothing to do.
  request_vault_setup: {
    effectClass: "reversible",
    reads: "own",
    port: "browser",
    slots: {},
  },
  request_vault_import: {
    effectClass: "reversible",
    reads: "own",
    port: "browser",
    slots: {},
  },
  ask_question: { effectClass: "read", reads: "own" },
  // Their location, asked with the chat's own button and sent by them (BD7). It reaches only them.
  ask_location: { effectClass: "read", reads: "own" },
  // Says what a person is about to spend or promise, and waits for their yes.
  confirm_commitment: {
    effectClass: "irreversible",
    reads: "own",
    slots: { payee: "payee", amountMinor: "amount" },
  },

  // Finding, booking and buying. A search reads a vendor and sends what it found as a card. A
  // booking or a purchase is asked about every time, bound to the exact thing, and only a rail's
  // own receipt says it happened. See `agent/tools/booking.ts` and `agent/tools/purchases.ts`.
  find_places: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "places",
  },
  find_table: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "reservations",
  },
  // A table's whole life: book after the yes, prove it, remember it, remind, move, cancel
  // (core/bookings, decisions BKR1 to BKR12, R2X7). Every write asks, bound to place, day, time,
  // party and deposit; only a proof says it happened. Its result, as list_bookings', names the
  // venue as its listing did (SCX1).
  manage_table: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "reservations",
    slots: {
      venue: "payee",
      at: "date",
      party_size: "words",
      booking_id: "id",
      time_zone: "words",
      venue_page: "url",
      partner: "id",
      partner_venue_id: "id",
      deposit_minor: "amount",
      no_show_fee_minor: "amount",
      accepted_fee_minor: "amount",
      currency: "words",
      guest_given_name: "words",
      guest_family_name: "words",
    },
  },
  // Their bookings ahead, by their own words, for a change or a cancel (BKR8).
  list_bookings: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  search_flights: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "flights",
  },
  search_stays: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "stays",
  },
  find_events: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "tickets",
  },
  // Tickets from chat (field round 2, C2; TX-5, TX-7; TAT1, TAT2, TAT4): seats held up to the
  // press that pays, bought on one yes to those seats, every fee and the total, the tickets in the
  // chat. A cancel asks with the seller's own refund rules.
  hold_tickets: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "tickets",
  },
  // Both hand back the seller's own lines, a receipt's or its refund rules (SCX1's rule, SCV-PV12).
  buy_tickets: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "tickets",
    slots: {
      seller: "id",
      page: "url",
      title: "words",
      venue: "payee",
      at: "date",
      count: "words",
      time_zone: "words",
      address: "words",
      seats: "words",
      tickets_minor: "amount",
      fees: "words",
      total_minor: "amount",
      currency: "words",
    },
  },
  cancel_tickets: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "tickets",
    slots: {
      booking_id: "id",
      seller: "id",
      title: "words",
      at: "date",
      count: "words",
    },
  },
  // Appointments from chat (field round 2, C2; AP-5; TAT1 to TAT3, TAT6): book, move and cancel,
  // each yes showing the price and the cancellation policy, a late one its fee; a health booking
  // sends only what its form requires plus what the person chose, never a note (MKV2).
  find_appointments: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "appointments",
  },
  // Each names the place and its service as the partner's listing did (SCX1).
  list_appointments: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // Both hand back the partner's own lines, its policy's or a changed slot's (SCX1's rule,
  // SCV-PV12), as `cancel_appointment` already did.
  book_appointment: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "appointments",
    slots: {
      partner: "id",
      place: "payee",
      service: "words",
      category: "words",
      at: "date",
      time_zone: "words",
      location_id: "id",
      service_id: "id",
      staff_id: "id",
      reason_id: "id",
      note: "words",
      currency: "words",
      price_minor: "amount",
      deposit_minor: "amount",
      no_show_fee_minor: "amount",
      cancel_by: "date",
      change_by: "date",
      given_name: "words",
      family_name: "words",
      email: "words",
      phone: "words",
      born_on: "words",
      share: "words",
    },
  },
  change_appointment: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "appointments",
    slots: {
      appointment_id: "id",
      at: "date",
      location_id: "id",
      service_id: "id",
      staff_id: "id",
      accepted_fee_minor: "amount",
      place: "payee",
      service: "words",
      category: "words",
      currency: "words",
      price_minor: "amount",
      deposit_minor: "amount",
      no_show_fee_minor: "amount",
      cancel_by: "date",
      change_by: "date",
      given_name: "words",
      family_name: "words",
      email: "words",
      phone: "words",
      born_on: "words",
      share: "words",
    },
  },
  cancel_appointment: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "appointments",
    slots: {
      appointment_id: "id",
      place: "payee",
      service: "words",
      at: "date",
      category: "words",
      accepted_fee_minor: "amount",
      currency: "words",
      price_minor: "amount",
      deposit_minor: "amount",
      no_show_fee_minor: "amount",
      cancel_by: "date",
      change_by: "date",
    },
  },
  ride_link: { effectClass: "read", reads: "own", port: "rides" },
  // Food, grocery and ride orders from chat (field round 2, C1; ODC-4, RD-4, GR-7; ORT1 to ORT9).
  // A place, a cancel and an issue ask every time, in words built from the call: the store, each
  // item, the total and the quote's check, or the fee. The desk refuses any other yes (ORT2). No
  // port: one tool serves three chains, and an empty chain gives an empty answer.
  order_find: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  order_menu: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  ride_options: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // Prices and keeps a quote on the booking ledger; sends nothing that orders.
  order_quote: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // Its receipt names the store and the provider as their listing gave them (SCZ2).
  order_place: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    slots: {
      order_id: "id",
      store: "payee",
      items: "words",
      total_minor: "amount",
      currency: "words",
      check: "words",
      rider_first_name: "words",
      rider_phone: "words",
    },
  },
  order_track: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // Its receipt names the store as its listing gave it (SCZ2).
  order_cancel: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    slots: {
      order_id: "id",
      store: "payee",
      fee_minor: "amount",
      currency: "words",
    },
  },
  // A report to a provider cannot be taken back, and the table has no separate write class. Its
  // result hands back the provider's receipt lines and, where it takes issues only in its app, the
  // provider's link (SCV-PV18).
  order_issue: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    slots: { order_id: "id", kind: "words", item_ids: "id", words: "words" },
  },
  // The store and its items as its menu named them (SCX1).
  order_usual: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // On wherever buying is, so an option can be handed to the seller's own page with one yes. A
  // booking made through a vendor still needs `bookingOrders`, which the tool checks (BK10). Its
  // receipt names the supplier, the airline or hotel, as its offer gave it (SCZ2).
  book_travel: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "flights",
    feature: "payments",
    slots: {
      offer_id: "id",
      amount_minor: "amount",
      travellers: "words",
      seller_page: "url",
      supplier: "payee",
    },
  },
  // A partner flight or stay after it is booked (round 3b, W5; BT item 5, WTP3): pay a hold,
  // change its dates, cancel, or show its receipt, each asked with the partner's own terms. The
  // receipt is the partner's own text, its supplier's name in it (SCZ2).
  manage_trip: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "flights",
    feature: "payments",
    slots: {
      action: "words",
      booking: "id",
      depart_on: "date",
      return_on: "date",
      check_in: "date",
      check_out: "date",
    },
  },
  buy: {
    effectClass: "irreversible",
    reads: "own",
    port: "payments",
    feature: "payments",
    slots: {
      merchant_origin: "url",
      merchant_name: "payee",
      total_minor: "amount",
      checkout_url: "url",
      upi_payee_address: "payee",
      merchant_contact: "words",
    },
  },
  // The store's receipt: its order id and its order page's link, as the store's checkout gave them
  // (SCV-PV19).
  finish_purchase: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "payments",
    feature: "payments",
    slots: { purchase_id: "id" },
  },
  cancel_purchase: {
    effectClass: "reversible",
    reads: "own",
    port: "payments",
    feature: "payments",
    slots: { purchase_id: "id" },
  },
  return_purchase: {
    effectClass: "reversible",
    reads: "own",
    feature: "payments",
    slots: { purchase_id: "id" },
  },
  // After-sale from chat (field round 2, C3; PU-7; AST1 to AST10): follow an order bought anywhere
  // from the store's own mail, track it, and cancel, return or chase its refund. A cancel or a
  // return asks every time, with after_sale_terms' question word for word (window and fee in it).
  // Named apart from C1's `order_*` so no row of one catches the other (AST2).
  after_sale_follow: {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    port: "mail",
  },
  after_sale_track: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  after_sale_terms: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
  },
  after_sale_refund: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  // Neither is code's sentences alone (SCV-PV19, correcting SCX1's walk): terms that changed hand
  // back the question again, which quotes the order's first item as the store's mail named it, and
  // the store's page is the link its mail gave (`record.statusPage`), as after_sale_follow reads.
  after_sale_cancel: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "email",
    slots: {
      store: "words",
      order_id: "id",
      reason: "words",
      question: "words",
    },
  },
  after_sale_return: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "email",
    slots: {
      store: "words",
      order_id: "id",
      reason: "words",
      question: "words",
    },
  },
  // Payments under a mandate (PM1 to PM14, R2X8): set in chat, on only by their yes to the exact
  // terms, each payment asked and bound. Behind `paymentRails`, off everywhere (BK13).
  set_payment_mandate: {
    effectClass: "reversible",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
    slots: {
      description: "words",
      payees: "payee",
      category: "words",
      currency: "words",
      per_payment_max_minor: "amount",
      budget_minor: "amount",
      kind: "words",
      frequency: "words",
      expires_at: "date",
    },
  },
  confirm_payment_mandate: {
    effectClass: "irreversible",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
    slots: { mandate_id: "id", terms_hash: "id", summary: "words" },
  },
  revoke_payment_mandate: {
    effectClass: "reversible",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
    slots: { mandate_id: "id" },
  },
  list_payment_mandates: {
    effectClass: "read",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
  },
  pay_under_mandate: {
    effectClass: "irreversible",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
    slots: {
      payee_id: "payee",
      payee_name: "payee",
      amount_minor: "amount",
      currency: "words",
      purpose: "words",
      request_id: "id",
    },
  },
  refund_payment: {
    effectClass: "irreversible",
    reads: "own",
    port: "mandate-payments",
    feature: "paymentRails",
    slots: {
      payment_key: "id",
      amount_minor: "amount",
      currency: "words",
      request_id: "id",
    },
  },
  // Only where buying is on, so a market that cannot buy carries none of this on every request.
  // An amount only something read had is asked about, with the amount shown; one they typed
  // saves with no question (the founders' answer F3, C3F3).
  set_spend_limits: {
    effectClass: "reversible",
    reads: "own",
    feature: "payments",
    slots: {
      currency: "words",
      per_purchase_minor: "amount",
      daily_minor: "amount",
      thirty_day_minor: "amount",
    },
  },
  // The money last mile: a UPI payment opened in their own UPI app, and a bill's PayID or BPAY as
  // copy buttons. Nothing moves money here; on at `internal` (FD1, EON3), off where a market opens.
  pay_by_upi: {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyLastMile",
    slots: {
      payee_address: "payee",
      payee_name: "payee",
      amount_minor: "amount",
      note: "words",
    },
  },
  bill_pay_buttons: {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyLastMile",
    slots: {
      payee: "payee",
      payid: "payee",
      bpay_biller_code: "payee",
      bpay_reference: "id",
      amount_minor: "amount",
    },
  },
  // Groups for their owner (8D, decisions GR7 to GR16). In a group: a poll put to the room, a bill
  // split with a card everyone taps, a reminder posted there, and stopping any of them, each in the
  // room the owner asked in; a split's total is theirs, checked in code. From their own chat: a
  // poll asked of one of their groups (always asked, with the group and the words), their pay
  // details for splits, sealed, and what a group said. Off wherever `groupChats` is.
  group_poll: {
    effectClass: "reversible",
    reads: "own",
    feature: "groupChats",
    slots: {},
  },
  split_bill: {
    effectClass: "reversible",
    reads: "own",
    feature: "groupChats",
    slots: {},
  },
  remind_group: {
    effectClass: "reversible",
    reads: "own",
    feature: "groupChats",
    slots: {},
  },
  group_cancel: {
    effectClass: "reversible",
    reads: "own",
    feature: "groupChats",
    slots: {},
  },
  // It and my_groups name a group by the title its members gave it (SCX1).
  ask_group: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "groupChats",
    slots: { group: "recipient", question: "words", options: "words" },
  },
  set_pay_details: {
    effectClass: "reversible",
    reads: "own",
    feature: "groupChats",
    slots: { upi_id: "payee", payid: "payee" },
  },
  forget_pay_details: { effectClass: "reversible", reads: "own", slots: {} },
  // "Forget my login for Amazon" (F50): only takes a kept sign-in away. On a turn that read nothing
  // it asks nothing; on one that read something it asks unless their own words that turn say
  // forget, sign out or log out (SAF11). No slot: the site's name is not judged by where it came from.
  forget_login: { effectClass: "reversible", reads: "own", slots: {} },
  catch_up_on_group: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    feature: "groupChats",
  },
  my_groups: {
    effectClass: "read",
    reads: "outside",
    screenAs: "person_message",
    feature: "groupChats",
  },
  // Each purchase's store and items as the store named them (SCX1).
  what_did_you_buy: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    feature: "payments",
  },
  how_paying_works: { effectClass: "read", reads: "own", feature: "payments" },

  // The browser worker's own tools. They need its browser. What a click or a field gets is not a
  // slot: a ref is issued by the system and a coordinate matches nothing. What stops a press that
  // commits them is `actGate`, on the element the page really has, bound to its site, its label
  // and the total shown, and pressed once (decision BW3). Their details go into a site only after
  // `share_details` (decision BW6). No tool runs a script a model wrote.
  manage_browsers: {
    effectClass: "reversible",
    reads: "own",
    port: "browser",
    slots: {},
  },
  browser_snapshot: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
  },
  browser_act: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    slots: {},
  },
  share_details: {
    effectClass: "reversible",
    reads: "own",
    port: "browser",
    slots: {},
  },
  // Fixed made-up stand-ins, never their details, to reach a booking's total (WQ3, VA4).
  fill_stand_ins: {
    effectClass: "reversible",
    reads: "own",
    port: "browser",
    feature: "bookingStandIns",
    slots: {},
  },
  // Hands the browser to the person for what only they should do, and waits for it back
  // (decision BW11). Off wherever the market's `liveView` is, so a kill takes it off the request.
  // Handed back, its result names the page's title as the site wrote it (`handoffSummary`, G16,
  // SCV-PV19).
  hand_to_person: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    feature: "liveView",
    slots: {},
  },
  computer_action: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "image_text",
    port: "browser",
    slots: {},
  },
  capture_browser_image: { effectClass: "read", reads: "own", port: "browser" },
  // The open page's own product photo, fetched on our server, captioned by code (CT1).
  send_page_photo: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
  },
  // Options a results page shows, kept only as the page shows them, as a card (RV3).
  report_options: {
    effectClass: "read",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
  },
  // A worker's items from their mail or calendar, kept as far as its own reads show them (CH9).
  report_findings: { effectClass: "read", reads: "own" },
  // Arithmetic over figures a job read, worked out by our code and kept as a read (OWN58).
  "work-out": { effectClass: "read", reads: "own" },
  // A saved route through a site, replayed through the same port with every step checked. It
  // stops before any press that commits them, which goes back through `actGate` (REC4). What a
  // slot is given is typed as `browser_act`'s fill is, under `share_details` for their details.
  site_recipe: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    feature: "browserRecipes",
    slots: {},
  },
  list_vault: { effectClass: "read", reads: "own", port: "browser" },
  fill_from_vault: {
    effectClass: "irreversible",
    reads: "own",
    port: "browser",
    accountAutomation: true,
    slots: {},
  },
  // An authenticator code the vault makes on our server for the site it was saved for, typed
  // straight into that site's code field and never shown to a model (N6, decision FN1).
  fill_code_from_vault: {
    effectClass: "irreversible",
    reads: "own",
    port: "browser",
    accountAutomation: true,
    slots: {},
  },
  // A file they sent, into a site's file field, after a yes that names the file and the site
  // (decision FN2). It never submits the form: that is `browser_act`'s, asked about by name. Its
  // result hands back the page's address after the upload, as the site wrote it (SCV-PV19).
  upload_file: {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    slots: {},
  },
  // A file a site offers (a bill, a receipt, a menu), kept for them under a cap and read by our
  // reader before anything is said about it (decision FN3, GAP-72). Never a press that commits.
  download_file: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "browser",
    slots: {},
  },
  // The store's own UPI payment, read off its page by code and handed to their UPI app (FN5). Its
  // result names the payee as the page's UPI link or QR code gave it (SCY2).
  hand_upi_to_app: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    feature: "moneyLastMile",
    slots: {},
  },
  // Australia's own "finish on your phone" card (FS7): the cart's lines and total read by code off
  // the page, sent to their own chat with the store's front page. Nothing is bought.
  hand_cart_over: {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    port: "browser",
    feature: "moneyLastMile",
    slots: {},
  },
  fill_from_link: {
    effectClass: "irreversible",
    reads: "own",
    port: "payments",
    feature: "payments",
    paymentMode: "link_card",
    slots: {},
  },

  // The coding workspace (decisions HX40 to HX44). A code job's worker hands its job to `run_code`,
  // and only the code agent's machine runs what a model wrote (HX1, AD9). Every one needs
  // `codeExecution`, off where a market opens and on for the founders at `internal` (FD1), and the
  // compute port, so `pnpm ctl set adapters.<compute adapter>.enabled false` takes every one of them
  // off the next request. Nothing here reaches anyone or changes anything outside the job's own
  // machine, which has no network (SB3), so none of them asks; a machine with egress would make
  // `bash` irreversible, and that is not in v1.
  run_code: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  bash: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  read_file: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  // A whole file, or exact replacements in one; both stay on the job's machine.
  write_file: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  edit_file: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  glob: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  grep: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  // The figures a job reports, worked out again by our own code (HX20), and the licence of code
  // from outside before it runs (HX15).
  check_results: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  check_licence: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  // What of their Office file survived an edit, compared part by part by our own code in the
  // machine and put on the record (HX122).
  check_kept: {
    effectClass: "read",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
  },
  // One Python session per project whose variables survive between calls, on the job's own machine
  // (HX168); and their files searched by name and by the words inside them, in that machine
  // (HX169). Only the code agent sees what either finds.
  python_session: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  search_files: {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "compute",
    feature: "codeExecution",
  },
  // A locked PDF opened with the password they gave, which only our code opens from its sealed
  // handle and hands to the machine as stdin: no model ever holds it (WS-02, HX45).
  unlock_file: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  // Their own file in, from the conversation our code wrote on the task (HX14); a page's file in,
  // under the worker's read set and web_fetch's gate; and long work run detached (HX-E).
  bring_file: {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "compute",
    feature: "codeExecution",
  },
  // It reads only a page in the worker's own read set and what that page lists, in code
  // (`workerReadTarget`), since a job has nobody to ask.
  bring_page_file: {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "page-read",
    feature: "codeExecution",
  },
  run_job: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  // Many items read one at a time by readers that share the job's own machine (SR16, HX181): it
  // reads, writes a table there, and reaches nobody.
  fan_out: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  // A file the job made, read back, checked for active content and kept for them alone; it goes
  // out with the job's result, as every worker's made file does (HX16).
  hand_back_file: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  // Recipes (HX-F, decisions HX80 to HX85): a code job that worked once, kept after one yes to
  // exactly what it will do. A run reads only what the recipe reads, offline, and never sends,
  // pays or posts; keeping one asks every time. Listing, pausing and deleting only show or take
  // away, so they need no feature: a market that turns code off can still clear them.
  "recipes-list": { effectClass: "read", reads: "own" },
  "recipes-save": {
    effectClass: "reversible",
    reads: "own",
    feature: "codeExecution",
    slots: {},
  },
  // No port on the row: only the code agent's tools and `run_code` name the compute port (AD9).
  // Its run reaches a machine through the gated port on every call, so a kill stops it there.
  "recipes-run": {
    effectClass: "reversible",
    reads: "machine",
    feature: "codeExecution",
    slots: {},
  },
  "recipes-update": { effectClass: "reversible", reads: "own", slots: {} },
  // Their connected account's data, paged by our code into the machine through that account's own
  // gated door, which asks its own port on every call as every connector read does: reads only,
  // and no key ever crosses (AD9).
  bring_connector_data: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    feature: "codeExecution",
  },
  // Their own records, every one in a window, counted by our code (OWN2): reads only, each through
  // its account's own gated door, offered to a job's worker alone, behind its switch. Named for
  // what it does, never for a record (the tool table names no tool for a call, a dial or a record).
  tally: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    feature: "ownRecords",
  },
  // A job that worked, kept as a draft recipe read off its own machine; keeping it for good asks,
  // in their chat, every time (HX80). A dashboard or report page from code, drawn by our own
  // renderer and kept with the job (HX85).
  keep_recipe: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  hand_back_page: {
    effectClass: "reversible",
    reads: "machine",
    port: "document",
    feature: "codeExecution",
    slots: {},
  },
  // A one-time link for a file too large for the chat, sent straight to the person in fixed words
  // and never through a model; what it carries lands in this conversation's kept files (HX19).
  request_upload_link: {
    effectClass: "reversible",
    reads: "own",
    port: "blob",
    feature: "codeExecution",
    slots: {},
  },
  // Their files across every chat of theirs, metadata only: a name, a kind, a size and dates, never
  // a word from inside one, and never in a group (HX160, HX164).
  workspace_files: {
    effectClass: "read",
    reads: "machine",
    port: "blob",
    feature: "codeExecution",
  },

  // A person's rights over what we hold. They reach nothing outside this deployment. A
  // read here tells them from the record itself, and no model has a say in what it says.
  what_do_you_know: { effectClass: "read", reads: "own" },
  what_did_you_do: { effectClass: "read", reads: "own" },
  export_my_data: { effectClass: "reversible", reads: "own", slots: {} },
  request_memory_page: { effectClass: "reversible", reads: "own", slots: {} },
  // The app (9D, AP3): a one-time link to their own chat, minted and sent in code, where it is on.
  open_app: {
    effectClass: "reversible",
    reads: "own",
    feature: "miniApp",
    slots: {},
  },
  delete_everything: { effectClass: "irreversible", reads: "own", slots: {} },
  // The routes saved for them through sites, and deleting them when they ask. It only takes away,
  // so it needs no browser and no feature: a market that turns recipes off can still clear them.
  "site-recipes-list": { effectClass: "read", reads: "own" },
  "site-recipes-delete": { effectClass: "reversible", reads: "own", slots: {} },
  change_consent: {
    effectClass: "reversible",
    reads: "own",
    slots: { said: "words" },
  },

  // The framework's catalog (CSP2, HX87): finding a deferred tool or a vetted MCP server's, and
  // running it by its own name, where a deferred tool asks the gate (FC7) and a server's asks
  // `mcpApproval` (`agent/lib/mcp/approval.ts`). A server writes its own tools' words and answers;
  // `eve__search` runs under no approval, so its words are pinned in `config/mcp.ts` and checked
  // before each mount (AGB-p1-p2-7), and screen coverage screens what both return.
  eve__search: {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
  },
  eve__tool: { effectClass: "read", reads: "outside", screenAs: "tool_result" },
  // What our MCP server serves to the person's own MCP clients (P3; AGP4, AGB-p3-1), behind
  // `mcpServer`, each `mcp-served__<name>` as `core/agent-protocols/mcp-server.ts` names it. No
  // `agent_update`: approvals and questions are answered only in their own chat. `agent_start` sets
  // one routine run that only looks things up, its words screened as an outside read and marked
  // as from outside (`agent/lib/mcp/served.ts`); the rest read our own record of those errands.
  "mcp-served__agent_start": {
    effectClass: "reversible",
    feature: "mcpServer",
    slots: { message: "words" },
    reads: "outside",
    screenAs: "tool_result",
    mcpPublish: true,
  },
  "mcp-served__agent_get": {
    effectClass: "read",
    feature: "mcpServer",
    reads: "own",
    mcpPublish: true,
  },
  "mcp-served__agent_cancel": {
    effectClass: "reversible",
    feature: "mcpServer",
    slots: { invocationId: "id" },
    reads: "own",
    mcpPublish: true,
  },
  "mcp-served__agent_list": {
    effectClass: "read",
    feature: "mcpServer",
    reads: "own",
    mcpPublish: true,
  },
  // The apps connected to our MCP server, in their own chat (AGB-p3-5): which, and disconnecting
  // one, which takes its access back at once and asks first.
  "agent-apps": { effectClass: "read", feature: "mcpServer", reads: "own" },
  "agent-app-disconnect": {
    effectClass: "reversible",
    feature: "mcpServer",
    slots: { app: "id" },
    reads: "own",
  },
  // A2A in their own chat (P4; AGP5, AGB-p4-p5-1): their address for other agents, off until they
  // turn it on, turned on or off and an agent blocked, each asked; what agents sent there, another
  // agent's words; and their answer to one, which reaches that agent, asked every time with the
  // agent and the words.
  "agent-handle": {
    effectClass: "reversible",
    feature: "a2aInbound",
    slots: { block: "recipient" },
    reads: "own",
  },
  // Bots on the chat channel as peers (agents round 2, s3, "P4b"; AGR-s3-1): which bots may reach
  // them at their address, one by username, each change asked. Behind its own switch, which is on
  // at `internal` only; a bot's message becomes a request `agent-requests` lists and
  // `agent-request-answer` answers in that bot's chat, after their yes to the exact words.
  "agent-bots": {
    effectClass: "reversible",
    feature: "telegramBotPeers",
    slots: { allow: "recipient", remove: "recipient" },
    reads: "own",
  },
  "agent-requests": {
    effectClass: "read",
    feature: "a2aInbound",
    reads: "outside",
    screenAs: "tool_result",
  },
  "agent-request-answer": {
    effectClass: "irreversible",
    feature: "a2aInbound",
    slots: { request: "id", to: "recipient", answer: "words" },
    reads: "own",
  },
  // A2A outbound (P5; AGP6, AGB-p4-p5-4): another agent's signed card at the domain they named, and
  // one message of theirs to it, asked every time with the domain and the exact words.
  agent_find: {
    effectClass: "read",
    port: "agent-peers",
    feature: "a2aOutbound",
    reads: "outside",
    screenAs: "tool_result",
  },
  agent_ask: {
    effectClass: "irreversible",
    port: "agent-peers",
    feature: "a2aOutbound",
    slots: { recipient: "recipient", words: "words", id: "id" },
    reads: "outside",
    screenAs: "tool_result",
  },
  // Finding a time with someone (agents round 2, s1; AGR-s1-1 to AGR-s1-3): their circle, then
  // their own AI assistant (A2A), then email, or three free times for an agent's meeting request.
  // It reads their own calendar for busy times only and sends nothing: each route's own tool asks
  // with the exact words. Each route asks the gate for its own switch, as them; a peer's card is
  // only verified, and none of its words is shown, so it reads their own record alone.
  "find-time": {
    effectClass: "read",
    reads: "own",
    port: "calendar",
  },
  // Errands with businesses (agents round 2, s2; AGR-s2-2, AGR-s2-3): quotes from at least three,
  // a refund, a cancellation or an order chased, each business by its own AI agent first (its card,
  // or the one its UCP profile names, verified) and email otherwise, as one errand with one status.
  // It sends nothing: agent_ask and agent-email-send each ask with the exact words. A card or a
  // profile is only verified and none of its words is shown; what it returns is their own record,
  // with the figures a business quoted as the model recorded them from that business's answer,
  // which agent_ask's own screen and taint already covered.
  "business-errand": {
    effectClass: "read",
    reads: "own",
    feature: "businessAgents",
  },
  // The framework's own, and memory. They reach nothing outside this deployment.
  "eve__*": { effectClass: "read", reads: "outside", screenAs: "tool_result" },
  "personal_info__*": {
    effectClass: "reversible",
    reads: "own",
    personalMemory: true,
    slots: { "*": "words" },
  },
  "profile__*": {
    effectClass: "reversible",
    reads: "own",
    personalMemory: true,
    slots: { "*": "words" },
  },
  "workstreams__*": {
    effectClass: "reversible",
    reads: "own",
    personalMemory: true,
    slots: { "*": "words" },
  },
} as const;
