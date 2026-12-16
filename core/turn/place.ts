/**
 * Where someone is, in the words a trusted slot of the guide's three things to try takes (the
 * registry release, decision PRG210): a market's one country by its English name, from the control
 * plane's entry for it, and a city from the time zone they stated, by the zone's own name for it.
 * Each is a read of its source, so whatever it is handed only a country's or a zone's city's name
 * comes out, and never a sentence. Pure.
 */
import { isZone } from "./timezone/clock";

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** The one country a market serves, by its English name, or nothing where it serves several or none. */
export function countryNameOf(
  entry: { readonly countries: readonly string[] } | undefined
) {
  const countries = entry?.countries ?? [];
  const [only] = countries;
  return countries.length === 1 && only !== undefined
    ? regionNames.of(only)
    : undefined;
}

/** The city a time zone is named by ("Australia/Sydney" is Sydney), or nothing for no zone. */
export function cityOfZone(zone: string) {
  if (!isZone(zone)) return undefined;
  return zone.split("/").at(-1)?.replaceAll("_", " ");
}
