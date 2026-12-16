/**
 * `office/scripts/apply_theme.js`, ported from anthropics/skills 1780c5e (decisions SBX1 and SBX2),
 * run on this host's Node against the same pptxgenjs 4.0.1 the image carries: a fixture deck gets
 * the twelve brand scheme colours in `ppt/theme/theme1.xml`, leaves with no ZIP folder entries, and
 * a dash that is not a dash style or a scheme colour in a hex-only option is refused with the deck
 * left as it was. As in the image, the script runs from a folder with no package.json of ours above
 * it (the repository's says "type": "module") and finds pptxgenjs through NODE_PATH. The Python validators run inside the image's self-check (`pptx-theme` and
 * `office-validators`), under gVisor, since this host carries no lxml.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { imageFolder } from "../tools/spec.ts";

const scripts = path.join(imageFolder, "office", "scripts");
const fromScripts = createRequire(path.join(scripts, "apply_theme.js"));
const pptxgenjs = (() => {
  try {
    return fromScripts.resolve("pptxgenjs");
  } catch {
    return undefined;
  }
})();
// The folder that holds pptxgenjs, as /opt/sandbox/node/node_modules is in the image.
const nodePath = pptxgenjs?.slice(0, pptxgenjs.lastIndexOf("/pptxgenjs/") + 1);
const work = mkdtempSync(path.join(tmpdir(), "office-theme-"));
const applyTheme = path.join(work, "apply_theme.js");
copyFileSync(path.join(scripts, "apply_theme.js"), applyTheme);
// Node by its own path, so the child's environment holds NODE_PATH and nothing of this process's.
const node = process.execPath;
const env = { NODE_ENV: "test", NODE_PATH: nodePath ?? "" } as const;

const slots = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
] as const;
const brand = [
  "1B2A3A",
  "FAF7F2",
  "2E4A62",
  "E9E2D6",
  "C8553D",
  "2A9D8F",
  "E9C46A",
  "264653",
  "F4A261",
  "8AB17D",
  "1D6FA3",
  "6D597A",
];
const theme = {
  name: "Fixture & Co",
  colors: Object.fromEntries(slots.map((slot, i) => [slot, brand[i]])),
};
writeFileSync(path.join(work, "theme.json"), JSON.stringify(theme));

// The ZIP read with Info-ZIP's unzip, as the skills check it: entry names, and one part's text.
function entries(file: string) {
  const listed = spawnSync("unzip", ["-Z1", file], { encoding: "utf8" });
  expect({ status: listed.status, stderr: listed.stderr }).toMatchObject({
    status: 0,
  });
  return listed.stdout.split("\n").filter(Boolean);
}
function part(file: string, name: string) {
  return spawnSync("unzip", ["-p", file, name], { encoding: "utf8" }).stdout;
}

function deck(name: string, options: { dash?: string; grid?: string } = {}) {
  const file = path.join(work, name);
  const script = `
const P = require("pptxgenjs");
const p = new P();
p.layout = "LAYOUT_16x9";
p.theme = { headFontFace: "Arial", bodyFontFace: "Arial" };
const C = p.SchemeColor;
const s = p.addSlide();
s.background = { color: C.background1 };
s.addText("Quarter in review", { x: 0.5, y: 0.4, w: 9, h: 0.8, fontSize: 36, bold: true, color: C.text1, isTextBox: true });
s.addChart(p.charts.LINE, [
  { name: "North", labels: ["Q1", "Q2", "Q3"], values: [3, 5, 8] },
  { name: "South", labels: ["Q1", "Q2", "Q3"], values: [2, 4, 6] },
], { x: 0.5, y: 1.4, w: 9, h: 3.8, lineDash: ${JSON.stringify(options.dash ?? "dash")}, valGridLine: { color: ${options.grid ?? '"E9E2D6"'}, size: 1 } });
p.writeFile({ fileName: ${JSON.stringify(file)} }).then(() => console.log("ok"));`;
  const made = spawnSync(node, ["-e", script], {
    cwd: work,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  expect({ status: made.status, stderr: made.stderr }).toMatchObject({
    status: 0,
  });
  return file;
}

function apply(file: string, out?: string) {
  return spawnSync(
    node,
    [applyTheme, file, path.join(work, "theme.json"), ...(out ? [out] : [])],
    { cwd: work, env, encoding: "utf8", timeout: 60_000 }
  );
}

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe.skipIf(pptxgenjs === undefined)(
  "apply_theme.js on a pptxgenjs deck (SBX2)",
  () => {
    it("writes the 12 brand scheme colours and the theme name into theme1.xml", () => {
      const source = deck("brand.pptx");
      const themed = path.join(work, "brand-themed.pptx");
      const result = apply(source, themed);
      expect({ status: result.status, stderr: result.stderr }).toMatchObject({
        status: 0,
      });
      const xml = part(themed, "ppt/theme/theme1.xml");
      const written = slots.filter((slot, i) =>
        xml.includes(
          `<a:${slot}><a:srgbClr val="${brand[i] ?? ""}"/></a:${slot}>`
        )
      );
      expect(written).toHaveLength(12);
      expect(xml).toContain('<a:clrScheme name="Fixture &amp; Co">');
      // The theme and its font scheme carry the brand's name too; the format scheme keeps Office's.
      expect(xml).toMatch(/<a:theme\b[^>]*name="Fixture &amp; Co"/u);
      expect(xml).toMatch(/<a:fontScheme name="Fixture &amp; Co"/u);
    });

    it("leaves 0 directory entries in the ZIP, where pptxgenjs wrote some", () => {
      const source = deck("folders.pptx");
      const folders = () =>
        entries(source).filter((name) => name.endsWith("/"));
      expect(folders().length).toBeGreaterThan(0);
      expect(apply(source).status).toBe(0);
      expect(folders()).toEqual([]);
      expect(entries(source)).toContain("ppt/theme/theme1.xml");
    });

    it("refuses a dash that is not a dash style, changing nothing", () => {
      const source = deck("bad-dash.pptx", { dash: "solid,dash" });
      const before = readFileSync(source);
      const result = apply(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("prstDash");
      expect(readFileSync(source).equals(before)).toBe(true);
    });

    it("refuses a scheme colour given to a hex-only option", () => {
      const source = deck("bad-hex.pptx", { grid: "C.background2" });
      const result = apply(source);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("not six hex digits");
    });
  }
);
