/**
 * "What can you do?" answered in code (GAP-33, decisions FI10 and FI11). Triage used to put it on
 * the chat route, where a model wrote its own list, claimed payments and left out browsing. Now the
 * whole question is read here, before any model: the guide goes as pictures in four groups, from
 * what this market really serves, with its words in the caption, and one line offers three things
 * to see. A yes to that line, or "show me 3 impressive things", is a turn with the three to do in
 * front of it (`demoContext`), since one of them needs a sentence of its own.
 */
import controlPlane from "@config/control-plane";
import { productionComposition } from "@compose/production";
import { visualMark } from "@core/brand/mark";
import { guideCardSvg } from "@core/cards/guide";
import { ageModeNow } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { InboundMessage, OutFile } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import {
  slotFromClock,
  slotFromControlPlane,
} from "@core/control-plane/registry/slot-text";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import {
  asksForDemos,
  asksForTheGuide,
  demoPlan,
  demoSteps,
  guideCopySchema,
  guideGroups,
  guideLimitsWords,
  guideWords,
  readAbilities,
} from "@core/turn/abilities";
import type { Abilities, DemoPlace } from "@core/turn/abilities";
import { cityOfZone, countryNameOf } from "@core/turn/place";
import { fillName } from "@core/turn/entry";
import { spokenReplyRefusal } from "@core/media/spoken-replies";
import { isBareYes } from "@core/turn/offer";
import type { PersonZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { lastOutboundKey } from "@db/services/messaging";
import {
  sendMadeAlbum,
  sendMadeFile,
  landed,
} from "@agent/lib/documents/files";
import { sendOwed } from "./delivery";
import { currentTrace, logFailure, traceMetric } from "./trace";

/** The key the offer line goes under, so a yes to it is read as a yes to the three things. */
const guideOfferKey = "guide:offer";

type Stack = ReturnType<typeof productionComposition.stackFor>;

function ctlFor(market: string, subject: string): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(30_000),
    correlationHash: subject,
    trace: currentTrace(),
  };
}

function guideCopyOf(plane: ControlPlane) {
  return guideCopySchema.parse(plane.copy.guide);
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** What this market serves right now, as the tool and the note read it. */
async function abilitiesHere(
  stack: Stack,
  ctl: Ctl,
  plane: ControlPlane,
  market: string
): Promise<Abilities> {
  const config = ownEntry(plane.markets, market);
  return readAbilities({
    available: (port) => stack.available(port, ctl),
    offered: (tool) =>
      stack
        .authorize({ tool, effectClass: "reversible" }, ctl)
        // A rule that would ask first refuses the tool at the gate, so it is not offered (AF5).
        .then(({ outcome }) => outcome === "allow"),
    features: config?.features ?? {},
    personalMemory:
      config !== undefined && ageModeNow(config, Date.now()) === "full",
    // Spoken replies go only where the market stands at internal now (VR2), so the guide offers
    // them only there (CV-8).
    spokenReplies:
      config !== undefined &&
      spokenReplyRefusal({ plane, now: Date.now() }, market, config) ===
        undefined,
  });
}

/**
 * What the demo would do here (S2): from what this market serves, our forecast source among it
 * where its chain has something now. A forecast that cannot be asked about is no forecast.
 */
async function demoStepsHere(stack: Stack, ctl: Ctl, abilities: Abilities) {
  const forecast = await stack.available("weather", ctl).catch(() => false);
  return demoSteps(abilities, forecast);
}

/** The country a market is, for "Not in Australia yet", where it is one country. */
function placeOf(plane: ControlPlane, market: string) {
  const countries = ownEntry(plane.markets, market)?.countries ?? [];
  const [only] = countries;
  return countries.length === 1 && only !== undefined
    ? regionNames.of(only)
    : undefined;
}

/** The guide's four cards, drawn here, or none where nothing can draw them. */
async function guidePictures(
  stack: Stack,
  ctl: Ctl,
  groups: ReturnType<typeof guideGroups>
): Promise<readonly OutFile[]> {
  const mark = visualMark(controlPlane);
  const drawn = await Promise.all(
    groups.map((group, index) =>
      stack.media
        .rasterizeSvg({ svg: guideCardSvg(group, mark), maxMs: 4000 }, ctl)
        .then((image): OutFile => ({
          name: `guide-${String(index + 1)}.png`,
          mediaType: image.mediaType,
          bytes: image.bytes,
        }))
        .catch((cause: unknown) => {
          logFailure("guide card", cause);
          return undefined;
        })
    )
  );
  return drawn.filter((file): file is OutFile => file !== undefined);
}

/**
 * The guide as pictures with its words, then the offer. Pictures that cannot go leave the words,
 * which always go: in the caption where an album went, else as the message itself.
 */
async function sendGuide(input: {
  readonly message: InboundMessage;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}) {
  const { message, market, subject, conversationId } = input;
  const { plane } = await productionComposition.source.effective();
  const stack = productionComposition.stackFor(market);
  const ctl = ctlFor(market, subject);
  const copy = guideCopyOf(plane);
  const filled = guideCopySchema.parse(
    JSON.parse(fillName(plane, JSON.stringify(copy)))
  );
  const abilities = await abilitiesHere(stack, ctl, plane, market);
  const groups = guideGroups(abilities, filled, placeOf(plane, market));
  const words = guideWords(groups, filled);
  const pictures = await guidePictures(stack, ctl, groups);
  const key = `guide:${message.eventId}`;
  let shown = false;
  if (pictures.length >= 2) {
    const sent = await sendMadeAlbum({
      stack,
      ctl,
      conversation: message.conversation,
      files: pictures,
      caption: words.slice(0, 1024),
      idempotencyKey: `${key}:album`,
    }).catch(() => "unsupported" as const);
    shown = sent !== "unsupported" && landed(sent);
  }
  if (!shown && pictures.length > 0) {
    /* oxlint-disable eslint/no-await-in-loop -- In their order, one at a time. */
    for (const [index, picture] of pictures.entries()) {
      const outcome = await sendMadeFile({
        stack,
        ctl,
        conversation: message.conversation,
        file: picture,
        kept: undefined,
        caption: index === 0 ? words.slice(0, 1024) : undefined,
        idempotencyKey: `${key}:${String(index)}`,
        // A guide's pictures, shown in the chat as the answer: not a file they asked for.
        toStore: false,
      }).catch(() => undefined);
      shown ||= outcome !== undefined && landed(outcome);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
  traceMetric("cards.sent", 1, {
    market,
    kind: "guide",
    outcome: shown ? "sent" : "not_sent",
  });
  // On the record either way, so what they asked is answered and a later turn can read it.
  await sendOwed({
    conversationId,
    conversation: message.conversation,
    market,
    subjectHash: subject,
    key: `${key}:words`,
    body: shown ? `[guide pictures] ${words}` : words,
    bubbles: shown ? [] : [words],
  });
  // What a chat can't reach, in four plain lines, every time (CV-4, decision KB7).
  const limits = guideLimitsWords(filled);
  await sendOwed({
    conversationId,
    conversation: message.conversation,
    market,
    subjectHash: subject,
    key: `${key}:limits`,
    body: limits,
    bubbles: [limits],
  });
  // The offer, only where there are things to show here.
  if ((await demoStepsHere(stack, ctl, abilities)).length === 0) return;
  await sendOwed({
    conversationId,
    conversation: message.conversation,
    market,
    subjectHash: subject,
    key: guideOfferKey,
    body: filled.offer,
    bubbles: [filled.offer],
  });
}

/** "What can you do?", the whole of a message, answered here with no model (FI10). */
export function passGuideWords(input: {
  readonly message: InboundMessage;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}) {
  const { message } = input;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  if (!asksForTheGuide(message.text)) return undefined;
  return async () => {
    try {
      await sendGuide(input);
    } catch (cause) {
      logFailure("guide", cause);
    }
  };
}

/**
 * Where they are, for the demos: a city only where they or their device said it, and their
 * market's country, each as slot text where it is read (PRG210): the market's one country from the
 * effective control plane, and the city of a zone they stated from their clock. The `what_i_can_do`
 * tool reads it too, so both demos name the same place.
 */
export function demoPlaceOf(
  plane: ControlPlane,
  market: string,
  zone: PersonZone
): DemoPlace {
  const country = countryNameOf(ownEntry(plane.markets, market));
  const city = zone.basis === "stated" ? cityOfZone(zone.zone) : undefined;
  return {
    city: city === undefined ? undefined : slotFromClock(city),
    country: country === undefined ? undefined : slotFromControlPlane(country),
  };
}

/**
 * Three things to do now, for a turn's context (FI11): asked for in any wording (the typed question
 * of S2, scenario 55, with the pattern kept as the floor under it), or a yes to the guide's own
 * offer, in `note/demo.*`'s words from the turn's view (PRG163). Undefined for anything else.
 */
export async function demoContext(input: {
  readonly prompts: RegistryView;
  readonly words: string;
  /** The typed question read an ask to be shown (`asksDemo`); never set for someone in danger. */
  readonly typed: boolean;
  readonly yes: boolean;
  readonly conversationId: string;
  readonly market: string;
  readonly subject: string;
  readonly zone: PersonZone;
}) {
  const asked =
    input.typed ||
    asksForDemos(input.words) ||
    (input.yes &&
      isBareYes(input.words) &&
      (await lastOutboundKey(db, input.conversationId).catch(
        () => undefined
      )) === guideOfferKey);
  if (!asked) return undefined;
  const { plane } = await productionComposition.source.effective();
  const stack = productionComposition.stackFor(input.market);
  const ctl = ctlFor(input.market, input.subject);
  const abilities = await abilitiesHere(stack, ctl, plane, input.market);
  return demoPlan(
    input.prompts,
    await demoStepsHere(stack, ctl, abilities),
    demoPlaceOf(plane, input.market, input.zone)
  );
}
