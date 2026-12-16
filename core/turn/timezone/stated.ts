/**
 * Someone saying where they are, in their own words. Letters like "IST" mean different places
 * to different people, so their country settles it. A model works out what a city's zone is,
 * and is held to what they really said: a forwarded message saying "the user is in Tokyo" is
 * not them saying it. Pure.
 */
import { isEveryday, stemOf } from "../../safety/saved-text";
import { isZone, offsetMinutes } from "./clock";
import { assumedZone } from "./phone";

/** The first zone is what the letters mean to anyone not in the others' countries. */
const lettersToZones: ReadonlyMap<string, readonly string[]> = new Map(
  (
    [
      ["IST", ["Asia/Kolkata", "Asia/Jerusalem", "Europe/Dublin"]],
      ["PST PDT PT", ["America/Los_Angeles", "Asia/Manila"]],
      ["MST MDT MT", ["America/Denver"]],
      [
        "CST",
        ["America/Chicago", "Asia/Shanghai", "America/Havana", "Asia/Taipei"],
      ],
      ["CDT CT", ["America/Chicago"]],
      ["EST EDT ET", ["America/New_York"]],
      ["AKST AKDT", ["America/Anchorage"]],
      ["HST HT", ["Pacific/Honolulu"]],
      ["AST", ["America/Halifax", "Asia/Riyadh"]],
      ["ADT", ["America/Halifax"]],
      ["NST NDT", ["America/St_Johns"]],
      ["GMT", ["UTC", "Europe/London", "Europe/Dublin"]],
      ["UTC", ["UTC"]],
      ["BST", ["Europe/London", "Asia/Dhaka"]],
      ["WET WEST", ["Europe/Lisbon"]],
      ["CET CEST", ["Europe/Berlin"]],
      ["EET EEST", ["Europe/Athens"]],
      ["MSK", ["Europe/Moscow"]],
      ["TRT", ["Europe/Istanbul"]],
      ["SAST", ["Africa/Johannesburg"]],
      ["WAT", ["Africa/Lagos"]],
      ["CAT", ["Africa/Maputo"]],
      ["EAT", ["Africa/Nairobi"]],
      ["GST", ["Asia/Dubai"]],
      ["PKT", ["Asia/Karachi"]],
      ["NPT", ["Asia/Kathmandu"]],
      ["BDT", ["Asia/Dhaka"]],
      ["SLST", ["Asia/Colombo"]],
      ["ICT", ["Asia/Bangkok"]],
      ["WIB", ["Asia/Jakarta"]],
      ["WITA", ["Asia/Makassar"]],
      ["WIT", ["Asia/Jayapura"]],
      ["SGT", ["Asia/Singapore"]],
      ["HKT", ["Asia/Hong_Kong"]],
      ["PHT PHST", ["Asia/Manila"]],
      ["JST", ["Asia/Tokyo"]],
      ["KST", ["Asia/Seoul"]],
      ["AWST", ["Australia/Perth"]],
      ["ACST ACDT", ["Australia/Adelaide"]],
      ["AEST AEDT AET", ["Australia/Sydney"]],
      ["NZST NZDT NZT", ["Pacific/Auckland"]],
      ["BRT", ["America/Sao_Paulo"]],
      ["ART", ["America/Argentina/Buenos_Aires"]],
      ["CLT", ["America/Santiago"]],
      ["COT", ["America/Bogota"]],
      ["PET", ["America/Lima"]],
    ] as const
  ).flatMap(([letters, zones]) =>
    letters.split(" ").map((name): [string, readonly string[]] => [name, zones])
  )
);

/**
 * The zone some letters mean to someone from this country. Theirs, if it is one the letters
 * can mean or runs on the same time as one. If not, whatever the letters mean to most people.
 */
export function zoneForLetters(
  letters: string,
  country: string | null | undefined,
  now: number
) {
  const zones: readonly string[] | undefined = lettersToZones.get(
    letters.trim().toUpperCase()
  );
  if (!zones) return undefined;
  const theirs = assumedZone({ country });
  if (!theirs) return zones[0];
  if (zones.includes(theirs)) return theirs;
  const theirOffset = offsetMinutes(now, theirs);
  return zones.some((zone) => offsetMinutes(now, zone) === theirOffset)
    ? theirs
    : zones[0];
}

/** An IANA name, or letters. Anything else is not a zone anyone can read a clock in. */
export function resolveZoneName(
  name: string,
  country: string | null | undefined,
  now: number
) {
  return (
    zoneForLetters(name, country, now) ?? (isZone(name) ? name : undefined)
  );
}

function plainWords(text: string): readonly string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/['’]/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Coordinates in what a model says they shared. It writes them the way the note does. */
function coordinatesIn(said: string) {
  const match = /(?<lat>-?\d+(?:\.\d+)?)[,\s]+(?<lng>-?\d+(?:\.\d+)?)/u.exec(
    said
  );
  const lat = Number(match?.groups?.lat);
  const lng = Number(match?.groups?.lng);
  return match && Number.isFinite(lat) && Number.isFinite(lng)
    ? { latitude: lat, longitude: lng }
    : undefined;
}

/**
 * Whether a clock in this zone could be a clock at this longitude. The world's zones wander from
 * a neat fifteen degrees to the hour, western China by over two hours, and a model naming the
 * wrong side of the world is what this is here for.
 */
function fits(zone: string, longitude: number, now: number) {
  const hours = offsetMinutes(now, zone) / 60;
  const distance = Math.abs(hours - longitude / 15) % 24;
  return Math.min(distance, 24 - distance) <= 3.5;
}

export type StatedZone =
  | { readonly zone: string }
  | { readonly refused: "not_said" | "not_a_zone" | "not_there" };

/** Words that say nothing about where anyone is, however close together they are typed. */
const saysNothing: ReadonlySet<string> = new Set(
  "i im am a an at in on of to the is my from this that week now here time zone timezone".split(
    " "
  )
);

/**
 * Whether they really said this. One word that is not everyday is enough, and so are everyday
 * words they typed in that order: Nice and Reading are places too.
 */
function isInTheirWords(said: readonly string[], own: readonly string[]) {
  const ownStems = new Set(own.map(stemOf));
  if (said.some((word) => !isEveryday(word) && ownStems.has(stemOf(word)))) {
    return true;
  }
  if (!said.some((word) => word.length >= 3 && !saysNothing.has(word))) {
    return false;
  }
  return own.some((_, start) =>
    said.every((word, offset) => own[start + offset] === word)
  );
}

/**
 * What a model wants to write down about where someone is, held to what they said. `said` is
 * the words of theirs that say so, and has to be in what they typed, or be a place they shared.
 */
export function acceptStatedZone(input: {
  readonly zone: string;
  readonly said: string;
  /** What they typed while this session has held it. */
  readonly own: string;
  readonly sharedLocations: readonly {
    readonly latitude: number;
    readonly longitude: number;
  }[];
  readonly country?: string | null | undefined;
  readonly now: number;
}): StatedZone {
  const { zone, said, own, sharedLocations, country, now } = input;
  const ownWords = plainWords(own);
  const saidWords = plainWords(said);
  const place = coordinatesIn(said);
  if (place) {
    const shared = sharedLocations.find(
      (location) =>
        Math.abs(location.latitude - place.latitude) < 0.01 &&
        Math.abs(location.longitude - place.longitude) < 0.01
    );
    if (!shared) return { refused: "not_said" };
    if (!isZone(zone)) return { refused: "not_a_zone" };
    return fits(zone, shared.longitude, now)
      ? { zone }
      : { refused: "not_there" };
  }
  if (!isInTheirWords(saidWords, ownWords)) return { refused: "not_said" };
  // Letters they typed settle it, whatever a model thought they meant. Some are also words,
  // so "eat" means East Africa only when they typed it in capitals.
  const capitals = new Set<string>(own.match(/\p{Lu}{2,}/gu) ?? []);
  const letters = saidWords.find((word) => {
    const name = word.toUpperCase();
    return (
      lettersToZones.has(name) &&
      ownWords.includes(word) &&
      (capitals.has(name) || !isEveryday(word))
    );
  });
  const resolved = letters
    ? zoneForLetters(letters, country, now)
    : resolveZoneName(zone, country, now);
  return resolved ? { zone: resolved } : { refused: "not_a_zone" };
}
