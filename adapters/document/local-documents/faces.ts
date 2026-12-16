/**
 * The typefaces a PDF embeds (field round 1, decision THM5): Lato for a sans theme and PT Serif
 * for a serif one, both under the SIL Open Font License 1.1, whose text sits beside them in
 * `fonts/` and in `licenses/`. They are read from this adapter's own folder, found by walking up
 * from this module, so a bundled server that keeps the source tree beside it finds them too.
 * Where they cannot be found, a PDF falls back to the built-in faces of the same kind and is still
 * made.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Faces {
  readonly regular: Uint8Array;
  readonly bold: Uint8Array;
  readonly italic: Uint8Array;
}

const files = {
  sans: ["lato-regular.ttf", "lato-bold.ttf", "lato-italic.ttf"],
  serif: ["pt-serif-regular.ttf", "pt-serif-bold.ttf", "pt-serif-italic.ttf"],
} as const;

/** The built-in faces of the same kind, which draw the same characters the check allows. */
export const builtIn = {
  sans: {
    regular: "Helvetica",
    bold: "Helvetica-Bold",
    italic: "Helvetica-Oblique",
  },
  serif: { regular: "Times-Roman", bold: "Times-Bold", italic: "Times-Italic" },
} as const;

function fontFolder() {
  let folder: string;
  try {
    folder = dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
  for (let depth = 0; depth < 8; depth += 1) {
    for (const candidate of [
      join(folder, "fonts"),
      join(folder, "adapters", "document", "local-documents", "fonts"),
    ]) {
      if (existsSync(join(candidate, files.sans[0]))) return candidate;
    }
    const up = dirname(folder);
    if (up === folder) break;
    folder = up;
  }
  return undefined;
}

/** The three faces of a kind, read fresh, or nothing when they are not on this machine. */
export function facesOf(kind: "sans" | "serif"): Faces | undefined {
  const folder = fontFolder();
  if (!folder) return undefined;
  try {
    const [regular, bold, italic] = files[kind].map(
      (name) => new Uint8Array(readFileSync(join(folder, name)))
    );
    if (!regular || !bold || !italic) return undefined;
    return { regular, bold, italic };
  } catch {
    return undefined;
  }
}
