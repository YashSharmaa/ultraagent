/**
 * The controls an obligation can name as `automated` or `supportedBy`. Each says what runs it
 * and which test proves it, and `tests/compliance/controls.test.ts` fails if either stops
 * existing. Having a control does not settle what a law asks, and `limit` says where it stops.
 */
export const controlLibrary = {
  "gate.deny_market": {
    what: "A denied place gets one line and leaves a hash, before any model call, including through a +1 iMessage line.",
    runs: [
      "core/control-plane/decide.ts#decideMarketStatus",
      "agent/lib/messaging/admission.ts#admit",
    ],
    proofs: [
      {
        file: "tests/compliance/gate.test.ts",
        test: "refuses a denied country through a +1 iMessage line before any model call",
      },
      {
        file: "core/control-plane/tests/decide.test.ts",
        test: "refuses a denied market with every channel on, for anyone at all",
      },
    ],
  },
  "gate.held_no_capture": {
    what: "A held place gets one line and leaves a hash and a country for 30 days, with no model call.",
    runs: [
      "core/compliance/blocks.ts#noCaptureCountries",
      "agent/lib/messaging/sweep.ts#sweepMessaging",
    ],
    proofs: [
      {
        file: "tests/compliance/gate.test.ts",
        test: "keeps a hash and a country for a held place, and purges them after 30 days",
      },
    ],
  },
  "decline.no_marketing_offer": {
    what: "A decline states a fact and links a page. Wording that asks anything is refused at validation.",
    runs: ["core/turn/entry.ts#declineText"],
    proofs: [
      {
        file: "tests/compliance/gate.test.ts",
        test: "says a decline with a page and asks nothing in the thread",
      },
      {
        file: "tests/compliance/markets.test.ts",
        test: "refuses decline wording that asks anything",
      },
    ],
  },
  "disclosure.engine": {
    what: "The first message, the daily notice, the 3-hour reminder, the plain answer to a sincere question ahead of any model, what is said before money, and the name with its (AI), on the one delivery path every line goes through.",
    runs: [
      "core/turn/disclosure.ts#decideNotice",
      "agent/lib/messaging/delivery.ts#sendDisclosure",
    ],
    proofs: [
      {
        file: "core/turn/tests/disclosure.test.ts",
        test: "is not skipped because the last notice was a minute ago",
      },
    ],
    limit:
      "The name is put on by an operator running `pnpm ctl telegram setup` and `pnpm ctl imessage setup`, once per bot and line. WhatsApp's is not built. A sincere question is read in English. Mail to a third party is its own control, `disclosure.third_party_label`.",
  },
  "optout.natural_language": {
    what: "A whole message such as stop acts at once on that channel with no model.",
    runs: ["core/turn/onboarding.ts#isStopRequest"],
    proofs: [
      {
        file: "core/turn/tests/onboarding.test.ts",
        test: "stops at once, and records that consent went with it",
      },
      // The words themselves. What is above takes the signal as given and reads no text.
      {
        file: "core/turn/tests/onboarding.test.ts",
        test: "reads the words themselves, alone and in any case",
      },
      {
        file: "core/turn/tests/onboarding.test.ts",
        test: "leaves a request to stop something to a model",
      },
    ],
    limit:
      "English and whole messages only, and it does not reach a person's other channels (decision T2). A voice note saying stop is not read as one, because a recording can be played at the phone.",
  },
  "incident.clocks": {
    what: "An incident computes each regime's notification clock from its seed for the affected markets, and lists who must be told. It sends nothing.",
    runs: ["core/compliance/incident.ts#incidentClocks"],
    proofs: [
      {
        file: "core/compliance/tests/incident.test.ts",
        test: "reads every deadline from the seed, so changing a seed moves the deadline",
      },
      {
        file: "scripts/ctl/tests/compliance.test.ts",
        test: "opens an incident, computes the clocks and sends nothing",
      },
    ],
    limit:
      "A person still sends each notice, and business days are counted with no public holidays, which errs early.",
  },
  "promo.off": {
    what: "Promotional messages are off in every market, and nothing in the product sends one.",
    runs: ["config/markets.ts#buildMarkets"],
    proofs: [
      {
        file: "tests/compliance/markets.test.ts",
        test: "keeps promotional messages off everywhere",
      },
    ],
  },
  "output_guard.identity": {
    what: "A sentence claiming to be human, alive, to have a body, a backstory or feelings, to be a friend or partner, that a person is reading, or to hold a licence is removed on the delivery path, and the true line or a short one takes its place, so a block is never silence.",
    runs: ["core/turn/output-guard.ts#guardOutput"],
    proofs: [
      {
        file: "core/turn/tests/output-guard.test.ts",
        test: "is the true thing, when someone claims to be a person",
      },
    ],
    limit:
      "English patterns and not a classifier, so a claim worded another way passes. What it caught and what it missed, with the sample size, is measured by `pnpm eval:guard`. The rules were tuned on an earlier sample of the same prompts.",
  },
  "crisis.protocol": {
    what: "A message that a model on the triage call reads as someone possibly thinking of harming themselves, an eating disorder or harming someone else gets the market's crisis service in fixed words before the model that answers. A clear reading also stops what is running and turns the tools off, repeats while the signal does and names other places to turn, and no guard's rewrite can weaken it. Published at /trust/crisis.",
    runs: [
      "core/safety/crisis.ts#readDanger",
      "core/safety/crisis.ts#decideCrisisStep",
      "core/safety/crisis.ts#keepingReferral",
      "agent/lib/messaging/crisis.ts#answerCrisis",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "refers in fixed words ahead of the model that answers, and the turn it starts has no tools",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "says it again while the signal continues, and says more the second time",
      },
      {
        file: "tests/compliance/market-behaviour.test.ts",
        test: "publishes the crisis protocol: what happens, to whom, and what is kept",
      },
    ],
    limit:
      "A model's reading, measured in English on made-up messages by `pnpm eval:safety`. When triage is late or failed only a very short list is read until it comes, and a signal worded another way reaches the answering model, which is told what to do. Nobody is alerted and nothing calls anyone. Whether this is evidence-based, or enough, is a legal question not settled here.",
  },
  "crisis.counters": {
    what: "Each referral counts by US state and day, with no person and no words, and comes out as `pnpm ctl crisis-report` and as last year's total on /trust/crisis.",
    runs: [
      "core/safety/crisis.ts#reportingStateOf",
      "agent/lib/audit/crisis.ts#recordCrisisReferral",
      "db/services/telemetry.ts#crisisCountsForYear",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "counts it by state, with a number and no words, in the state the number is from",
      },
      {
        file: "tests/agent/channels/public-record.test.ts",
        test: "publishes what the person looked at, each a state and a number",
      },
      {
        file: "tests/compliance/market-behaviour.test.ts",
        test: "a state with a market of its own says that, whatever the number",
      },
    ],
    limit:
      "An area code says where a number was issued, only Washington and Oregon have a list, and a number with no state counts as unknown. Nothing is filed anywhere: an operator runs the report.",
  },
  "age.stop_on_signal": {
    what: "Someone who plainly says they are under the market's legal age, read by a model on the triage call, or who answers the neutral question that way, is stopped with one short line before the model that answers, and nothing they send after that is stored or read beyond a correction their market accepts. Anything less gets one neutral question. Nothing deletes on this: someone younger than the market's `deleteBelow` opens a case for an operator to decide, and they can ask for it themselves.",
    runs: [
      "core/safety/age.ts#readOwnAge",
      "core/safety/age.ts#decideAgeStep",
      "agent/lib/messaging/age.ts#answerAgeSign",
      "agent/lib/messaging/age.ts#passAgeStep",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "stops service on a plain statement, with one line, no turn and nothing stored",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "someone under 13 is an operator's to decide about, with a clock, and nothing goes on a sentence",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "a year of birth lifts it, on the record, where the market takes their word",
      },
      // The words themselves, a flat statement among them, and what only looks like one.
      {
        file: "core/safety/tests/age.test.ts",
        test: "reads a flat statement of being under age",
      },
      {
        file: "core/safety/tests/age.test.ts",
        test: "does not read an adult's sentence that only looks like one",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "what is left of the patterns can ask and can never stop anyone",
      },
      // What Washington's reading adds for everyone: nothing keeps someone here or brings them back.
      {
        file: "core/turn/tests/output-guard.test.ts",
        test: "Please don't go.",
      },
    ],
    limit:
      "Measured in English, and only what someone says of themselves, so a child who does not say so is not found, and a model reads an adult's sentence wrongly at the rate `pnpm eval:safety` gives. Whether a correction in their own words, and a case in place of a deletion, is enough for a child who says so is a legal question not settled here, and so is whether one question is enough for a sign short of a statement where the standard is reason to believe, as in Connecticut. A self-declaration is whatever someone types.",
  },
  "age.self_declare": {
    what: "Someone is asked once, in neutral words validation will not let name an age, after their first answer has landed. A market that takes more than a person's word gets a stub that fails closed, so a declaration unlocks nothing there.",
    runs: [
      "core/compliance/blocks.ts#ageMethodRefusal",
      "core/compliance/blocks.ts#ageResultCounts",
      "agent/lib/messaging/age.ts#askAgeIfDue",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "a year of birth is thanked, kept as a result, and goes nowhere",
      },
      {
        file: "tests/compliance/market-behaviour.test.ts",
        test: "New York takes more than a word, so the vendor stub answers and fails closed",
      },
    ],
    limit:
      "A self-declaration is whatever someone chooses to type. No vendor is integrated, so a market that asks for more serves only what its unverified mode allows.",
  },
  "proactive.initiate": {
    what: "Everything we start goes through one path that reads consent, a stop on any channel, a crisis pause, quiet hours on the person's clock, a daily cap per person, whether they are mid-conversation and whether it sells anything, and writes to the ledger before it goes.",
    runs: [
      "core/proactive/decide.ts#decideInitiate",
      "core/proactive/words.ts#readsAsPromotion",
      "agent/lib/messaging/proactive.ts#reachPerson",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "keeps quiet hours on their clock for a rhythm, and holds it for morning",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "holds the one over the daily cap for tomorrow, and loses nothing",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "holds on another channel with the same number",
      },
      {
        file: "tests/agent/messaging/outbound-paths.test.ts",
        test: "is only ever a say on an existing thread, never the provider's cold start",
      },
    ],
    limit:
      "A time zone can be assumed from a number, and with none known a country's zones stand in. Selling is read from English word lists. The agent's own ideas have no consent step, so nothing sends those.",
  },
  "health.memory_consent": {
    what: "A fact that reads as about someone's health is not saved until they say yes in the thread, with a link to the health policy. The yes goes on the consent record, and nothing we start says one.",
    runs: [
      "core/safety/health.ts#readsAsHealthFact",
      "core/safety/health.ts#healthVerdictOf",
      "agent/lib/messaging/health.ts#healthOfSave",
      "agent/lib/messaging/health.ts#memoryConsentGate",
      "core/proactive/words.ts#proactiveText",
    ],
    proofs: [
      {
        file: "tests/agent/tools/taint-wiring.test.ts",
        test: "asks first on a session that has read nothing, on every way to save it",
      },
      {
        file: "tests/agent/messaging/health-typed.test.ts",
        test: "asks first on a turn whose message read as health, with the health question (was not)",
      },
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "does not say a fact about their health on a lock screen",
      },
    ],
    // Rewritten with the typed question (MEM-HEALTH-TYPED, decision TQ3).
    limit:
      "English word lists are the floor, and a typed question reads the person's message in triage in any wording, or the line itself where that reading was not in time, which asks when it cannot answer. Both are readings measured on made-up sets, not on real traffic, and an edit on the memory page has the lists alone. It reads what is being saved and not a transcript, which stays what a person sent.",
  },
  "health.covered_entity_signal": {
    what: "Someone saying they use this for patients, or a clinic's or health plan's inbox, opens one case with a 30-day clock for an operator, tells them once that this is not for that, and holds a code and a hash and no words.",
    runs: [
      "core/safety/health.ts#readProfessionalSignal",
      "agent/lib/messaging/health.ts#noteProfessionalSignal",
      "db/services/cases.ts#openComplianceCase",
    ],
    proofs: [
      {
        file: "tests/compliance/market-wiring.test.ts",
        test: "opens one case with a 30-day clock, says so once, holds no words, and the turn goes on",
      },
      {
        file: "scripts/ctl/tests/market-behaviour.test.ts",
        test: "shows each with its clock, and exits non-zero once one has run out",
      },
    ],
    limit:
      "English phrases, and it does not decline the person or stop a connector: an operator acts on the case. No connector to a clinic is offered, so there is nothing yet to stop.",
  },
  "disclosure.third_party_label": {
    what: "Mail to someone who is not the person says who it is from the first time, is approved every time, and carries a market's own mark on whatever leaves the service, which comes from config.",
    runs: [
      "core/turn/disclosure.ts#thirdPartyMessage",
      "agent/lib/messaging/third-party.ts#asThirdPartyMessage",
    ],
    proofs: [
      {
        file: "tests/agent/messaging/third-party.test.ts",
        test: "says who it comes from the first time, and not after that",
      },
      {
        file: "tests/agent/messaging/third-party.test.ts",
        test: "goes on every message, not only the first",
      },
    ],
    limit:
      "Mail is the only way to reach someone else and no market is offered it yet, so this has run on real SQL and not on a real stack. Korea's wording is a draft.",
  },
  "sms.ignored": {
    what: "An SMS sender is not believed: it hears nothing and leaves nothing, and no reply can go out over SMS.",
    runs: ["core/turn/entry.ts#senderIsProven"],
    proofs: [
      {
        file: "tests/control-plane/entry-transports.test.ts",
        test: "is iMessage, and not SMS, whatever a market would like",
      },
    ],
  },
  "copy.no_hipaa_claim": {
    what: "No copy in config or the agent's instructions says the product is HIPAA compliant.",
    runs: ["core/turn/entry.ts#fillName"],
    proofs: [
      {
        file: "tests/compliance/markets.test.ts",
        test: "says nothing about being HIPAA compliant in any copy",
      },
    ],
  },
  "retention.schedule": {
    what: "A schedule per data class and market, from config, that a job enforces. Each batch leaves a ledger row with a class and a count, a law's floor moves words into a sealed store and they end on its date, and a legal hold outranks all of it.",
    runs: [
      "core/rights/retention.ts#retentionSchedule",
      "compose/retention-schedule.ts#runRetentionSchedule",
    ],
    proofs: [
      {
        file: "tests/rights/schedule.test.ts",
        test: "stay a day short of it, and leave at it, with one row on the ledger saying how many",
      },
      {
        file: "tests/rights/schedule.test.ts",
        test: "keeps all of theirs past any limit, and nobody else's",
      },
      {
        file: "tests/rights/retention.test.ts",
        test: "list every class, with who enforces it and why",
      },
    ],
    limit:
      "Infrastructure logs and backups are the host's to keep to, which nothing here can check. Memory goes after a year idle with no notice first, which the research asks for.",
  },
  "retention.world_stamp": {
    what: "Every run the framework makes keeps nothing past its end, whichever way it starts, and has no title anyone could have written. Its rows and queued jobs then go on the schedule.",
    runs: [
      "agent/lib/workflow-world.ts#createWorld",
      "db/services/erasure.ts#deleteRunTrees",
    ],
    proofs: [
      {
        file: "tests/rights/world.test.ts",
        test: "gets no title anyone could have written",
      },
      {
        file: "tests/rights/world-rows.test.ts",
        test: "takes the jobs that name it, in the clear or inside their encoded body, and nothing else",
      },
    ],
    limit:
      "Holds for this framework release. A later release could add a table, which is found by its column, or a new place to keep words, which is not.",
  },
  "consent.ledger": {
    what: "Every consent and withdrawal is a row with a scope, a source and a time and no words. A withdrawal in plain words holds at once, and an export carries all of it.",
    runs: [
      "db/services/rights.ts#recordConsent",
      "core/rights/consent.ts#consentStanding",
      "agent/lib/rights/door.ts#passRightsRequest",
    ],
    proofs: [
      {
        file: "tests/rights/requests-rows.test.ts",
        test: "adds a row for every change and rewrites none",
      },
      {
        file: "tests/rights/door.test.ts",
        test: "holds at once and takes out what reads as one, leaving the rest",
      },
      {
        file: "tests/rights/tools.test.ts",
        test: "takes effect at once, in the person's own words, with no question asked",
      },
    ],
    limit:
      "Whole messages in English at the door, and anything else through a model's tool. A channel that does not ask first records nothing until someone withdraws.",
  },
  "rights.request_timer": {
    what: "Every rights request opens with a deadline from the regimes its market lists, the soonest that binds, with our own 10 days beside it, listed for operators with an exit code.",
    runs: [
      "core/rights/timer.ts#rightsTimer",
      "scripts/ctl/rights.ts#runRightsList",
    ],
    proofs: [
      {
        file: "tests/rights/timer.test.ts",
        test: "comes from a seed the market lists, and says which",
      },
      {
        file: "tests/rights/timer.test.ts",
        test: "falls on the day the seed's clock says, and not a day later",
      },
      {
        file: "scripts/ctl/tests/rights.test.ts",
        test: "exits 1 when one is past its deadline, so a cron can say so",
      },
    ],
    limit:
      "One clock per request. A request that takes more than one clock, such as a confirmation and an answer, shows the sooner.",
  },
  "rights.chat_intents": {
    what: "Know, did, export and delete work by asking, at the door with no model for a whole message in a short list, and through a tool for anything else. The answer is written from our records and goes out directly, so a model has no say in it.",
    runs: [
      "agent/lib/rights/door.ts#passRightsRequest",
      "agent/lib/rights/desk.ts#whatWeDidText",
    ],
    proofs: [
      {
        file: "tests/rights/door.test.ts",
        test: "is answered, on the record, and put in no transcript",
      },
      {
        file: "tests/rights/tools.test.ts",
        test: "so a model has nothing to add to the record",
      },
      // What it says, from what is on the ledger, and not only that it said something.
      {
        file: "tests/rights/door.test.ts",
        test: "reports a row nobody really did, because the ledger says so",
      },
      {
        file: "tests/rights/door.test.ts",
        test: "does not say it finished something they said no to",
      },
    ],
    limit:
      "A model that answers a reworded question without calling the tool at all can still say what it likes. What it writes in a response that does call one is taken out.",
  },
  "rights.erase_receipt": {
    what: "A yes starts one deletion: on the ledger first, running work stopped, the framework's rows, files, what a vendor holds, then every row of ours in one transaction, and a signed receipt that says what stayed, why and until when.",
    runs: [
      "agent/lib/rights/erasure.ts#runDueErasures",
      "db/services/erasure.ts#eraseSubjectRows",
      "core/rights/receipt.ts#receiptSignedText",
    ],
    proofs: [
      {
        file: "tests/rights/erasure-rows.test.ts",
        test: "leaves none of a person's words in any table, and nobody else's goes",
      },
      {
        file: "tests/rights/coverage.test.ts",
        test: "has been classified, so a new one fails here until someone says what happens to it",
      },
      {
        file: "scripts/ctl/tests/rights.test.ts",
        test: "fails on one rewritten after it was signed",
      },
    ],
    limit:
      "One account per way of reaching someone, so another channel on the same number is named and not touched. What a provider already has is said with the longest period any of them states, naming none of them, and is not reached, and this has not been run against a loaded database.",
  },
  "retention.claim_gate": {
    what: "The doctor fails a market that claims zero retention while a vendor on its chain does not have it active, and the OpenAI data-sharing attestation is re-checked every 90 days.",
    runs: [
      "core/control-plane/doctor.ts#runDoctor",
      "core/control-plane/decide.ts#attestationProblems",
    ],
    proofs: [
      {
        file: "tests/compliance/ladder.test.ts",
        test: "fails a zero-retention claim while a vendor on the chain does not have it active",
      },
    ],
  },
  "age.unverified_mode": {
    what: "A market in no_personal_memory_no_persona takes memory tools off the request, reads no memory into a turn and tells the model to drop the persona.",
    runs: [
      "core/compliance/blocks.ts#ageModeNow",
      "core/control-plane/decide.ts#decide",
      "agent/lib/messaging/attributes.ts#personalMemoryOff",
    ],
    proofs: [
      {
        file: "tests/compliance/gate.test.ts",
        test: "runs a New York number without memory or persona",
      },
    ],
    limit:
      "An area code says where a number was issued. The persona is removed by an instruction to the model, not by a guard.",
  },
  "tools.no_voice_calls": {
    what: "No tool in the table places or records a call, and a tool not listed is never offered.",
    runs: ["core/control-plane/decide.ts#toolEntryOf"],
    proofs: [
      {
        file: "tests/compliance/markets.test.ts",
        test: "lists no tool that can place or record a call",
      },
    ],
  },
  "card.pan_guard": {
    what: "A card number in a message, a prompt, a transcript, a reply, a browser worker's tool result or a browser trace is removed before it is stored or sent, and a planted test card reaches none of inbound ingestion, model input, tool-result storage, logs or trace export.",
    runs: [
      "core/safety/card-guard.ts#guardInboundText",
      "core/safety/card-guard.ts#scrubCardsInResult",
      "core/safety/card-guard.ts#maskCardsInFile",
      "agent/subagents/browser-agent/lib/tool-results.ts#registeredTool",
    ],
    proofs: [
      {
        file: "core/safety/tests/card-guard.test.ts",
        test: "deletes the whole message and says the exact line",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "keeps none of the message and says none of it back",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "sends a vendor no card from the person, a model's tool call or a tool's result",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "stores a real worker tool's result with no card in it",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "writes no card from a failure's message, name or code",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "stores no card in a trace's task, result or rows, whoever hands one in",
      },
      {
        file: "tests/source/browser-tool-results.test.ts",
        test: "are defined, every one, through the scrub that keeps cards out of them",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "reads a statement PDF with the planted card in its header, and nothing past its last 4 goes on",
      },
      {
        file: "tests/safety/card-canary.test.ts",
        test: "sends no model a photo in which the planted card was seen, and keeps none",
      },
    ],
    limit:
      "A file's words show each card number by its last 4 digits (FCG1). A photo is read for a card only where a page reader runs on this machine (at internal, with local OCR on): elsewhere a photo of a card goes to the model as it was taken. A screenshot a page showed is kept as it was taken.",
  },
  "card.stored_cards_off": {
    what: "The doctor fails any market that keeps or carries cards with no QSA's written scoping on record, and the tool that fills a card is refused there.",
    runs: [
      "core/compliance/blocks.ts#claimsStoredCards",
      "core/control-plane/doctor.ts#runDoctor",
    ],
    proofs: [
      {
        file: "tests/compliance/ladder.test.ts",
        test: "fails stored cards with no QSA sign-off, whatever the status",
      },
    ],
  },
  "card.no_stored_security_code": {
    what: "The vault has no kind, field or form for a card, what was stored is deleted, the table refuses another, and a card's security code is named nowhere outside a short list that may only shrink.",
    runs: ["shared/vault/schema.ts#vaultCreateItemSchema"],
    proofs: [
      {
        file: "tests/compliance/no-card-storage.test.ts",
        test: "has no kind for one, and neither a save nor a setup link takes one",
      },
      {
        file: "tests/compliance/no-card-storage.test.ts",
        test: "names a card's security code nowhere outside that short list",
      },
      {
        file: "tests/compliance/no-card-storage.test.ts",
        test: "takes out what was stored, sealed value first, and the table then refuses another",
      },
    ],
    limit:
      "Link's one-time card is still filled by `fill_from_link`, which is off in every market until a QSA's note exists, and is not stored. A backup taken before the deletion still holds what was there, until it ages out.",
  },
  "account_automation.gate": {
    what: "A tool that logs in from our servers is refused unless the market's accountAutomation allows it and any sign-off it needs is on record.",
    runs: [
      "core/compliance/blocks.ts#accountAutomationRefusal",
      "core/control-plane/decide.ts#decide",
    ],
    proofs: [
      {
        file: "tests/compliance/ladder.test.ts",
        test: "keeps logged-in automation off until its sign-off is recorded",
      },
    ],
  },
  "spam.no_commercial_messages": {
    what: "No market can send a commercial message: promotional messages are off everywhere and nothing in the product sends one, and a stop or opt-out, including the TCPA's seven words, acts at once with no model or vendor.",
    runs: [
      "config/markets.ts#buildMarkets",
      "core/turn/onboarding.ts#isStopRequest",
    ],
    proofs: [
      {
        file: "tests/compliance/markets.test.ts",
        test: "keeps promotional messages off everywhere",
      },
      {
        file: "tests/compliance/stop-words.test.ts",
        test: "counts unsubscribe and opt out inside a sentence",
      },
      {
        file: "core/turn/tests/onboarding.test.ts",
        test: "stops at once, and records that consent went with it",
      },
    ],
    limit:
      "Before any market turns promotions on, every commercial message needs the sender's legal name and contact and its own unsubscribe, and those are not built (decision LB3). Answers to a person who writes on another channel still go.",
  },
  "retention.safety_records": {
    what: "Model and safety evaluation results on the ledger are kept 60 months, past two years and the rest of the year they were made.",
    runs: ["core/audit/events.ts#auditTierOf"],
    proofs: [
      {
        file: "tests/compliance/safety-records.test.ts",
        test: "keeps an evaluation result past two years and the rest of its year",
      },
    ],
    limit:
      "Guard evaluation runs are written to `evals/route-evals.md` by `--write`, not kept on the ledger. The safety assessment itself is a document still to be written (au-esafety-codes/dis-classification-and-assessment).",
  },
  "trust.vendor_countries": {
    what: "The public record lists every vendor from its own data-handling declaration, with where it processes and keeps data, and the consent step links that page before anything is sent.",
    runs: [
      "core/compliance/public-record.ts#publicStatement",
      "core/turn/entry.ts#onboardingText",
    ],
    proofs: [
      {
        file: "tests/compliance/overseas-notice.test.ts",
        test: "lists each vendor from its own declaration, with where it processes and keeps data",
      },
      {
        file: "tests/compliance/overseas-notice.test.ts",
        test: "links that page in the consent step, and says what it holds",
      },
    ],
    limit:
      "A deployment that cannot name its own address drops the link from the consent step. Whether the list's wording is enough for APP 5 and 8 is a legal question not settled here (au-privacy-act/app5-collection-notice).",
  },
  "notice.usage_counts": {
    what: "No market above internal counts usage until the notice before counting testers is written: the control plane refuses it on every load and every pnpm ctl set, and a tester hears the notice in the first line they get once they are in.",
    runs: [
      "core/beta/copy.ts#usageCountsNeedNotice",
      "agent/lib/messaging/welcome-line.ts#welcomeLine",
    ],
    proofs: [
      {
        file: "scripts/ctl/tests/beta.test.ts",
        test: "refuses usage counts at beta with no notice, and allows them with it (OP-4)",
      },
      {
        file: "tests/compliance/usage-notice.test.ts",
        test: "refuses a file that counts usage above internal with no notice",
      },
    ],
    limit:
      "Someone let in before the counts were turned on did not hear the notice in their welcome, so the counts go on before the first invite. Whether the words are enough for APP 5 or DPDP section 5 is a legal question not settled here.",
  },
  "vendor_list.sync": {
    what: "The model vendor's public country list is read every day and compared with ours. A served country it no longer names fails the job and is held at waitlist with an audited row by `--apply`, and a page that cannot be read fails closed.",
    runs: [
      "core/compliance/vendor-countries.ts#vendorListDiff",
      "scripts/ctl/vendor-countries.ts#runVendorCountries",
    ],
    proofs: [
      {
        file: "scripts/ctl/tests/vendor-countries.test.ts",
        test: "holds a market that can serve someone in a country the list dropped",
      },
      {
        file: "scripts/ctl/tests/vendor-countries.test.ts",
        test: "fails closed on a page it cannot read",
      },
    ],
    limit:
      "The daily job alerts and does not hold anything by itself: a person runs `--apply` against production. Territories the list does not name are marked unknown in our table and stay closed.",
  },
  "otp_relay.block": {
    what: "Where a market keeps codes out of chat (India), a message holding a one-time code or PIN beside the word that names it, card codes being the card guard's, is deleted before it is stored or read, and the person is told not to send them. No tool relays a code there: `loginCodes` is off.",
    runs: [
      "core/safety/otp-guard.ts#guardCodeText",
      "agent/lib/messaging/inbound.ts#acceptInboundMessage",
    ],
    proofs: [
      {
        file: "tests/compliance/otp-guard.test.ts",
        test: "only runs where a market keeps codes out of chat",
      },
    ],
    limit:
      "English, Hinglish and Hindi patterns, measured on 9 codes and 6 near misses written here, not a field sample. A bare number with no word beside it passes. In the live view a person types their own login code into the site, and blocking payment pages there is the browser's (wave 3b workstreams B and C).",
  },
  "proactive.no_feelings_questions": {
    what: "No line we start asks how someone feels or says we are always there: every follow-up after a moment, every help line, nudge and stop line, every note that shapes a reply's mode, every recall instruction and the later hello's words are fixed copy checked against the voice layer's lists of feelings questions and dependency lines, and those lists trim the same from every reply a model writes on every turn but a crisis one. A follow-up is a wish with one free offer at most, never a question about the occasion.",
    runs: [
      "core/proactive/moments.ts#followUpText",
      "core/turn/eq/voice.ts#saysAlwaysOn",
      "core/turn/eq/voice.ts#voiceTrims",
    ],
    proofs: [
      {
        file: "tests/compliance/no-feelings-questions.test.ts",
        test: "asks no question about feelings in any proactive line, mode note, recall instruction or later hello",
      },
      {
        file: "core/proactive/tests/moments.test.ts",
        test: "no line or offer sells, asks about feelings, claims one, or carries a name or a title",
      },
    ],
    limit:
      "Lists of English and Hinglish wordings, read over fixed copy and notes. What a model writes is held by the voice layer's trim, which reads the same lists and can miss a question worded another way. Whether a wish with a task offer, and a question about how an event went on a turn the person started, stay outside New York's \"unprompted emotion-based questions\" is a legal question not settled here.",
  },
  "attestation.no_training": {
    what: "A missing, false or lapsed account attestation denies the adapter that rests on it, in any market that requires no training.",
    runs: ["core/control-plane/decide.ts#attestationProblems"],
    proofs: [
      {
        file: "tests/control-plane/default-config.test.ts",
        test: "holds through the re-check date and lapses the day after",
      },
    ],
  },
};
