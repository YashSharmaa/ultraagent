/**
 * zod's string formats for anything a model fills in or is shown, such as a tool's input: the same
 * check on what reaches the code, said in its JSON Schema by the format's name alone. zod also
 * writes each format's own regex beside its name, about 90 tokens for a date-time and 60 for an
 * email, which a model reads no better than "date-time" or "email" and which a vendor with strict
 * schemas holds to the name anyway. Over the tools a person's turn holds that came to about 7,900
 * of its 63,500 fixed tokens, on every turn (decision EQ77). Leap days, offsets and every other
 * rule of the format are still checked here.
 */
import { z } from "zod";

/** Said by name: the JSON Schema keeps `format` and leaves the regex out. */
const byNameAlone = { pattern: undefined } as const;

export const formats = {
  isoDatetime: (params?: Parameters<typeof z.iso.datetime>[0]) =>
    z.iso.datetime(params).meta(byNameAlone),
  isoDate: (params?: Parameters<typeof z.iso.date>[0]) =>
    z.iso.date(params).meta(byNameAlone),
  email: (params?: Parameters<typeof z.email>[0]) =>
    z.email(params).meta(byNameAlone),
  uuid: (params?: Parameters<typeof z.uuid>[0]) =>
    z.uuid(params).meta(byNameAlone),
} as const;
