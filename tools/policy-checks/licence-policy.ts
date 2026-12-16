import type { LicencePolicy } from "./licences.ts";

/**
 * How each licence a package states is treated by `pnpm check:licences` (decision CI7). A licence
 * named nowhere here blocks until someone classes it. A reading must say what it is and why, and
 * a reading that matches no installed package fails the check, so this list only shrinks.
 */
export const licencePolicy: LicencePolicy = {
  classes: {
    // AGENTS.md's own list.
    MIT: "allowed",
    "Apache-2.0": "allowed",
    "BSD-2-Clause": "allowed",
    "BSD-3-Clause": "allowed",
    // Permissive, but not literally on that list.
    "0BSD": "permissive",
    "BlueOak-1.0.0": "permissive",
    "BSL-1.0": "permissive",
    "CC-BY-4.0": "permissive",
    "CC0-1.0": "permissive",
    ISC: "permissive",
    "MIT-0": "permissive",
    "Python-2.0": "permissive",
    "Unicode-3.0": "permissive",
    "Unicode-DFS-2016": "permissive",
    Unlicense: "permissive",
    Zlib: "permissive",
  },
  families: [
    { prefix: "GPL-", class: "never" },
    { prefix: "AGPL-", class: "never" },
    { prefix: "SSPL-", class: "never" },
    { prefix: "BUSL-", class: "never" },
    { prefix: "CC-BY-NC", class: "never" },
    { prefix: "Commons-Clause", class: "never" },
    { prefix: "Elastic-", class: "never" },
    { prefix: "EUPL-", class: "never" },
    { prefix: "OSL-", class: "never" },
    { prefix: "PolyForm-", class: "never" },
    { prefix: "LGPL-", class: "copyleft" },
    { prefix: "MPL-", class: "copyleft" },
    { prefix: "EPL-", class: "copyleft" },
    { prefix: "CDDL-", class: "copyleft" },
    { prefix: "CC-BY-SA-", class: "copyleft" },
  ],
  readings: [
    {
      kind: "copyleft",
      package: "@img/sharp-libvips-*",
      licence: "LGPL-3.0-or-later",
      why: "libvips, a prebuilt shared library sharp loads at run time, unmodified, one package per platform. The LGPL lets a program under any licence use it so long as it can be swapped for another build; for counsel",
    },
    {
      kind: "copyleft",
      package: "libheif-js",
      licence: "LGPL-3.0",
      why: "libheif built as a library heic-convert loads to read HEIC photos, unmodified; for counsel",
    },
    {
      kind: "copyleft",
      package: "lightningcss*",
      licence: "MPL-2.0",
      why: "the CSS compiler Tailwind runs when the app is built, unmodified, one package per platform. MPL's copyleft reaches only changes to its own files; for counsel",
    },
    {
      kind: "copyleft",
      package: "@edge-runtime/*",
      licence: "MPL-2.0",
      why: "the edge test environment Vitest can load, unmodified. It reaches the production tree only through better-auth's optional peer on Vitest; for counsel",
    },
    {
      kind: "read",
      package: "png-js",
      licence: "MIT",
      evidence:
        "Its package.json states none. LICENSE is the MIT text, copyright 2017 Devon Govett. pdfkit reads PNGs with it",
      licenceFiles: {
        LICENSE:
          "bdb26a2ec815931ed6a38f3416362566204ee85ecdef96702b636402da4c75c3",
      },
    },
  ],
};
