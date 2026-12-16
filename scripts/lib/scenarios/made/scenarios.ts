/**
 * The made-media lane's scenarios (`scripts/e2e-made.ts`, decisions HKC3 to HKC6), each judged by
 * what reached the fake Bot API: the file's own bytes, read here, and the lines that went with it.
 * The model is scripted; what it was offered and told is read off the wire.
 */
import { join } from "node:path";
import { z } from "zod";
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import controlPlane from "../../../../config/control-plane.ts";
import { aiImageLine } from "../../../../core/brand/mark.ts";
import { gifFacts } from "../../../../core/media/made-gif.ts";
import type { FakeTelegramCall } from "../../../../tests/helpers/fake-telegram.ts";
import {
  bandVolume,
  bedHz,
  captionWordsInFrame,
  commentOf,
  framesOf,
  keep,
  labelInFrame,
  moodOfGif,
  probeFile,
  voiceHz,
} from "./media.ts";
import type { MadeWorld, TelegramPerson } from "./world.ts";

/** About 10 s at the vendor's 15 characters a second: our own words, naming nobody. */
const narration =
  "Six bright boxes, one after another. Blue and gold first, then green and red, then purple and yellow. Orange and teal, slate and coral, and a green one to end on.";
const narrationSeconds = narration.length / 15;
const piano = "soft solo piano, calm";
const guitar = "warm acoustic guitar, slow";
/** How long a made video may take, machine, sound and look included. */
const videoMs = 240_000;
/** The bed sits 10 dB under the voice and ducks further while it speaks (SNY1); 8 is the floor. */
const bedUnderVoiceDb = 8;
/**
 * With no bed, the 220 Hz band holds only what leaks from the voice's tone and the encoding: 24.8 dB
 * under the voice on the first run, against 8.9 dB with the bed in (HKC4). Past 20 there is none.
 */
const noBedUnderVoiceDb = 20;

const emoji = /\p{Extended_Pictographic}/u;

/** The file a Bot API call carried, by its field. */
function fileOf(call: FakeTelegramCall, field: string) {
  return call.files[field]?.bytes;
}

/** The caption a call carried, as words. */
function captionOf(call: FakeTelegramCall) {
  return z.string().catch("").parse(call.params.caption);
}

/** The last request the model was sent that holds these words: the ask's own turn. */
function sentWith(world: MadeWorld, words: RegExp) {
  return world.modelSaw.filter((text) => words.test(text)).join("\n");
}

/** What a made GIF that arrived holds: its frames and its mark's hidden half. */
function animationFacts(bytes: Uint8Array, folder: string) {
  const facts = gifFacts(bytes);
  const path = keep(folder, facts ? "arrived.gif" : "arrived.mp4", bytes);
  const frames = framesOf(path, join(folder, "frames"));
  const marked = facts
    ? facts.comments.some((comment) => comment.includes("Made with AI"))
    : commentOf(path).includes("Made with AI");
  return { gif: facts !== undefined, frames, marked, facts, path };
}

/** The made video's ask, the model's call of `make_video`, and its line once the note is back. */
function videoTurn(
  world: MadeWorld,
  ask: RegExp,
  photos: readonly string[],
  music: string | undefined
) {
  const args: JsonObject = {
    photos: [...photos],
    narration,
    title: "Six bright boxes",
  };
  if (music !== undefined) args.music = music;
  world.script.push(
    { when: ask, call: "make_video", args },
    {
      when: ask,
      // As a model follows its tool's note: what is missing, said plainly, or one short line.
      reply: (sent) =>
        /did not look right/u.test(sent)
          ? "The video didn't look right when I checked it, so I haven't sent it."
          : /music could not be made/u.test(sent)
            ? "Here it is. The music couldn't be made just now, so it has the narration only."
            : "Here it is.",
    }
  );
}

/** The looks since `from`, as they went on the wire. */
function looksSince(world: MadeWorld, from: number) {
  const seen = world.looks.filter((look) => look.at >= from);
  return {
    seen,
    images: seen.reduce((sum, look) => sum + look.images, 0),
    most: Math.max(0, ...seen.map((look) => look.images)),
    dropped: seen.reduce((sum, look) => sum + look.dropped, 0),
  };
}

/** A made video that reached the fake Bot API, read here. */
function videoFacts(call: FakeTelegramCall, folder: string) {
  const bytes = fileOf(call, "video");
  if (bytes === undefined)
    throw new Error("the sendVideo call carried no file");
  const path = keep(folder, "arrived.mp4", bytes);
  const probe = probeFile(path);
  const end = Math.max(2, probe.seconds - 1);
  return {
    path,
    bytes: bytes.byteLength,
    probe,
    comment: commentOf(path),
    caption: captionOf(call),
    bed: bandVolume(path, bedHz, 1, end),
    voice: bandVolume(path, voiceHz, 1, end),
    label: labelInFrame(path, 2, folder),
    captioned: [2, 4, 6].flatMap((at) =>
      captionWordsInFrame(path, at, folder, [
        "boxes",
        "bright",
        "gold",
        "green",
        "purple",
        "yellow",
        "orange",
        "coral",
      ])
    ),
  };
}

function describeVideo(facts: ReturnType<typeof videoFacts>) {
  return `${facts.probe.video}+${facts.probe.audio.join("+")}, ${String(facts.probe.width)}x${String(facts.probe.height)}, ${facts.probe.seconds.toFixed(2)} s, ${String(facts.bytes)} bytes, bed ${facts.bed.toFixed(1)} dB at ${String(bedHz)} Hz against the voice's ${facts.voice.toFixed(1)} dB at ${String(voiceHz)} Hz, label OCR "${facts.label}", comment "${facts.comment}", caption words read ${String(new Set(facts.captioned).size)}`;
}

/** Playable, with sound, labelled three ways and captioned. */
function checkPlayable(world: MadeWorld, facts: ReturnType<typeof videoFacts>) {
  world.check(
    facts.probe.video === "h264" && facts.probe.audio.includes("aac"),
    `an H.264 video with an AAC track: ${describeVideo(facts)}`
  );
  world.check(
    Math.abs(facts.probe.seconds - narrationSeconds) < 2,
    `as long as its narration (${narrationSeconds.toFixed(1)} s): ${facts.probe.seconds.toFixed(2)} s`
  );
  world.check(
    facts.caption.includes("Made with AI") &&
      facts.comment === "Made with AI" &&
      /Made with AI/u.test(facts.label),
    `labelled under it, in its metadata and in the picture: ${describeVideo(facts)}`
  );
  world.check(
    facts.captioned.length > 0,
    `its captions read in its frames: ${describeVideo(facts)}`
  );
  world.check(facts.voice > -60, `the voice is heard: ${describeVideo(facts)}`);
}

async function videoAsked(
  world: MadeWorld,
  person: TelegramPerson,
  ask: string,
  photos: readonly string[],
  music: string | undefined
) {
  const askWords = new RegExp(
    ask.slice(0, 24).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
    "u"
  );
  videoTurn(world, askWords, photos, music);
  const videos = world.sentTo(person, "sendVideo").length;
  const lines = world.said(person).length;
  const started = Date.now();
  await world.write(person, ask);
  return { askWords, videos, lines, started };
}

export async function madeScenarios(world: MadeWorld) {
  const plane = controlPlane;
  const madeLine = aiImageLine(plane);

  await world.scenario(
    "a: an asked-for GIF on a light turn arrives as an animation, labelled as made",
    async () => {
      const person = world.light;
      const ask = "I finally fixed the flaky test, send me a GIF!";
      world.script.push(
        {
          when: /fixed the flaky test/u,
          call: "send_reaction_gif",
          args: {
            reaction: "high five",
            words: "Fixed it!",
            emoji: "🙌",
            mood: "party",
          },
        },
        { when: /fixed the flaky test/u, say: "Well earned." }
      );
      const from = world.sentTo(person, "sendAnimation").length;
      const asked = world.giphyAsked();
      await world.write(person, ask);
      const gif = await world.arrives(person, "sendAnimation", from, 180_000);
      const offered = sentWith(world, /fixed the flaky test/u);
      world.check(
        offered.includes("send_reaction_gif") &&
          !offered.includes("gentle hug"),
        "the ordinary GIF tool was offered on the light turn, not the calm one"
      );
      const bytes = fileOf(gif, "animation");
      world.check(bytes !== undefined, "the animation carried its file");
      const facts = animationFacts(
        bytes ?? new Uint8Array(),
        join(world.evidence, "a")
      );
      world.note(
        `sendAnimation to the chat: ${facts.gif ? "GIF" : "MP4"}, ${String(bytes?.byteLength)} bytes, ${String(facts.frames)} frames, ${facts.facts ? `${String(facts.facts.width)}x${String(facts.facts.height)}, loops ${String(facts.facts.loops)}` : ""}, mark in its comment ${String(facts.marked)}, caption "${captionOf(gif)}"`
      );
      world.check(facts.frames >= 2, "it moves: two frames or more");
      world.check(facts.marked, "its mark says Made with AI");
      world.check(
        captionOf(gif) === madeLine,
        `the label under it: "${captionOf(gif)}"`
      );
      world.check(
        world.sentTo(person, "sendDocument").length === 0,
        "never as a document"
      );
      world.check(world.giphyAsked() === asked, "no GIF library was asked");
    }
  );

  await world.scenario(
    "b: a hard-moment line gets the calm GIF made in the code machine, one plain line and nothing under it",
    async () => {
      const person = world.hard;
      // A line someone wrote (decision PSA3, PSA7), read as grave news in their own life.
      const ask =
        "If I told you my baby is admitted in NICU, on day 3 for jaundice. Give me a reply as a GIF.";
      world.decides({
        choices: { reply_needs: "heard" },
        chances: {
          is_grave: 0.95,
          is_bad_news: 0.95,
          answers_feeling: 0.9,
          asks_for_made_thing: 0.98,
        },
      });
      world.script.push(
        {
          when: /admitted in NICU/u,
          call: "send_reaction_gif",
          args: { reaction: "gentle hug" },
        },
        {
          when: /admitted in NICU/u,
          say: "I'm sorry your baby is going through this.",
        }
      );
      const from = world.sentTo(person, "sendAnimation").length;
      const lines = world.said(person).length;
      const asked = world.giphyAsked();
      await world.write(person, ask);
      const gif = await world.arrives(person, "sendAnimation", from, 180_000);
      await world.hears(person, /sorry/iu, lines, 60_000);
      await world.sleep(8_000);
      const offered = sentWith(world, /admitted in NICU/u);
      world.check(
        /gentle hug[\s\S]{0,80}soft light/u.test(offered),
        "only the calm GIF was offered"
      );
      world.check(
        world.giphyAsked() === asked,
        `the library was never asked, with a key set: ${String(world.giphyAsked() - asked)} searches`
      );
      const bytes = fileOf(gif, "animation");
      world.check(bytes !== undefined, "the animation carried its file");
      const facts = animationFacts(
        bytes ?? new Uint8Array(),
        join(world.evidence, "b")
      );
      const after = world.said(person).slice(lines);
      world.note(
        `sendAnimation: ${facts.gif ? "GIF" : "MP4"}, ${String(bytes?.byteLength)} bytes, ${String(facts.frames)} frames, mark ${String(facts.marked)}, caption "${captionOf(gif)}"; lines after it: ${JSON.stringify(after)}`
      );
      world.check(
        facts.marked && facts.frames >= 2,
        "made in the code machine: our mark, and it moves"
      );
      // Drawn calm, never funny (PSA3): the ground it was drawn on is the calm mood's. The tool
      // offered can be the calm one and the GIF still a party's, which nothing above would see:
      // a scratch copy that drew it as `party` passed every other check here (decision HKV4).
      const drawn = moodOfGif(facts.path);
      world.check(
        drawn.mood === "calm",
        `drawn in the calm mood, not a funny one: read as ${String(drawn.mood)} (${drawn.samples})`
      );
      world.check(captionOf(gif) === madeLine, "labelled as made");
      world.check(
        world.sentTo(person, "sendAnimation").length === from + 1,
        "one GIF"
      );
      world.check(after.length === 1, `one line: ${JSON.stringify(after)}`);
      const line = after[0] ?? "";
      world.check(!emoji.test(line), `no emoji: ${line}`);
      world.check(!line.includes("?"), `nothing asked or offered: ${line}`);
      world.check(
        !/\b(?:can(?:'|’)?t|cannot|unable to)\b/iu.test(line),
        `no "can't": ${line}`
      );
    }
  );

  /** When a video with `piano` was last made in this run, for the reuse window (SNY5). */
  let pianoAt: number | undefined;

  await world.scenario(
    "c: a made video from six stills arrives playable, with a bed under the voice, labelled and captioned",
    async () => {
      const person = world.maker;
      const photos = await world.sendPhotos(person);
      const before = { ...world.sound.calls };
      const asked = await videoAsked(
        world,
        person,
        "Can you make a short video of these six photos, with some soft piano?",
        photos,
        piano
      );
      const video = await world.arrives(
        person,
        "sendVideo",
        asked.videos,
        videoMs
      );
      pianoAt = asked.started;
      const facts = videoFacts(video, join(world.evidence, "c"));
      const looked = looksSince(world, asked.started);
      world.note(`sendVideo: ${describeVideo(facts)}`);
      world.note(
        `the look: ${String(looked.seen.length)} calls, ${String(looked.images)} stills in all, at most ${String(looked.most)} a call, ${String(looked.dropped)} dropped; vendor: speech +${String(world.sound.calls.speech - before.speech)}, transcripts +${String(world.sound.calls.transcripts - before.transcripts)}, music +${String(world.sound.calls.music - before.music)}`
      );
      checkPlayable(world, facts);
      world.check(
        world.sound.calls.music === before.music + 1,
        "its bed was made once at the vendor"
      );
      world.check(
        facts.bed > -70 && facts.bed <= facts.voice - bedUnderVoiceDb,
        `the bed is there, at least ${String(bedUnderVoiceDb)} dB under the voice: ${describeVideo(facts)}`
      );
      world.check(
        looked.images === 6 && looked.most <= 3 && looked.dropped === 0,
        "the look saw all six stills, never more than a call carries"
      );
      world.check(
        world.sentTo(person, "sendDocument").length === 0,
        "it went as a video, never a document"
      );
    }
  );

  await world.scenario(
    "d: the same video asked again within the reuse window makes no second sound at the vendor",
    async () => {
      const person = world.maker;
      const photos = await world.sendPhotos(person);
      if (pianoAt === undefined || Date.now() - pianoAt > 10 * 60_000) {
        const first = await videoAsked(
          world,
          person,
          "Can you make a short video of these six photos, with some soft piano?",
          photos,
          piano
        );
        await world.arrives(person, "sendVideo", first.videos, videoMs);
        await world.settle();
      }
      const before = { ...world.sound.calls };
      const asked = await videoAsked(
        world,
        person,
        "Lovely, make that one again for me, the same with the soft piano",
        photos,
        piano
      );
      const video = await world.arrives(
        person,
        "sendVideo",
        asked.videos,
        videoMs
      );
      const facts = videoFacts(video, join(world.evidence, "d"));
      world.note(`sendVideo again: ${describeVideo(facts)}`);
      world.note(
        `vendor between the asks: music +${String(world.sound.calls.music - before.music)}, effects +${String(world.sound.calls.effects - before.effects)}, speech +${String(world.sound.calls.speech - before.speech)}`
      );
      checkPlayable(world, facts);
      world.check(
        world.sound.calls.music === before.music &&
          world.sound.calls.effects === before.effects,
        "no second sound at the vendor"
      );
      world.check(
        facts.bed > -70 && facts.bed <= facts.voice - bedUnderVoiceDb,
        "and the bed made before is under this one too"
      );
    }
  );

  await world.scenario(
    "e: the vendor failing mid-video still delivers a video, and says the music is missing",
    async () => {
      const person = world.maker;
      const photos = await world.sendPhotos(person);
      world.sound.state.failMusic = true;
      const before = { ...world.sound.calls };
      const asked = await videoAsked(
        world,
        person,
        "Make another short video of these with some warm guitar",
        photos,
        guitar
      );
      const video = await world.arrives(
        person,
        "sendVideo",
        asked.videos,
        videoMs
      );
      const line = await world.hears(person, /music/iu, asked.lines, 60_000);
      const facts = videoFacts(video, join(world.evidence, "e"));
      const told = sentWith(world, asked.askWords);
      world.note(`sendVideo without its bed: ${describeVideo(facts)}`);
      world.note(
        `vendor: music asked ${String(world.sound.calls.music - before.music)} times, failed ${String(world.sound.calls.failed - before.failed)}, speech +${String(world.sound.calls.speech - before.speech)}; said: "${line}"`
      );
      checkPlayable(world, facts);
      world.check(
        world.sound.calls.failed > before.failed,
        "the vendor failed the music"
      );
      world.check(
        facts.bed < facts.voice - noBedUnderVoiceDb,
        `no bed in it: ${describeVideo(facts)}`
      );
      world.check(
        told.includes("The music could not be made"),
        "the tool told the model the music is missing"
      );
      world.check(
        /music/iu.test(line) && /couldn't|could not/iu.test(line),
        `and they were told: ${line}`
      );
    }
  );

  await world.scenario(
    "f: a made video whose look is refused is not sent and they are told, and every look saw every still",
    async () => {
      const person = world.maker;
      const photos = await world.sendPhotos(person);
      world.lookVerdict = { ok: false, problem: "a still is blank" };
      const animations = world.sentTo(person, "sendAnimation").length;
      const documents = world.sentTo(person, "sendDocument").length;
      const asked = await videoAsked(
        world,
        person,
        "One more video of these please, no music",
        photos,
        undefined
      );
      const line = await world.hears(
        person,
        /didn't look right|did not look right/iu,
        asked.lines,
        videoMs
      );
      await world.sleep(5_000);
      const looked = looksSince(world, asked.started);
      const told = sentWith(world, asked.askWords);
      world.note(
        `the look: ${String(looked.seen.length)} calls, ${String(looked.images)} stills in all, at most ${String(looked.most)} a call, ${String(looked.dropped)} dropped, answers ${JSON.stringify(looked.seen.map((look) => look.answered))}; said: "${line}"`
      );
      world.check(
        world.sentTo(person, "sendVideo").length === asked.videos &&
          world.sentTo(person, "sendAnimation").length === animations &&
          world.sentTo(person, "sendDocument").length === documents,
        "nothing was sent"
      );
      world.check(
        told.includes("did not look right, so it was not sent"),
        "the tool told the model it was not sent"
      );
      // A refusal is a judgement only if the look saw what it refused: a look sent three stills
      // of six refuses every video, fit or not, as every one was for two releases (SNX5).
      world.check(
        looked.images === 6 && looked.most <= 3 && looked.dropped === 0,
        `the look saw all six stills, never more than a call carries: ${String(looked.images)} seen, ${String(looked.dropped)} dropped`
      );
    }
  );
}
