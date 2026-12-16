/**
 * The design skills' text (field round 1, decisions DSK1 to DSK6): the core skill's budget, one
 * text in two places, the theme list the renderers take, and where every word came from. The
 * framework's own loading of them is proved in `design-skills-load.test.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rootSkillFile } from "@tests/helpers/prompts";
import {
  designDensities,
  designModes,
  schemeSlots,
  themeIds,
  themes,
} from "@core/design/themes";

const root = "agent/skills";
const code = "agent/subagents/code-agent/skills/design";
const deferred = [
  "design-slides",
  "design-docs",
  "design-sheets",
  "design-pages",
  "design-charts",
  "design-images",
  "design-refine",
] as const;

const rootSkills = ["design", ...deferred] as const;

/** A file's text; a root skill's as its seeds write it out (registry batch 3). */
const read = (path: string) => {
  const name = rootSkills.find((skill) => path === join(root, `${skill}.md`));
  return name === undefined ? readFileSync(path, "utf8") : rootSkillFile(name);
};
const core = read(join(root, "design.md"));

/** Every file this round adapted, in both places: a root skill as its seeds write it out. */
const adapted = [
  join(root, "design.md"),
  ...deferred.map((name) => join(root, `${name}.md`)),
  join(code, "SKILL.md"),
  ...deferred.map((name) => join(code, "references", `${name}.md`)),
  join(code, "references", "themes.md"),
  join(code, "references", "verify.md"),
];

/**
 * The code agent writes its decks' colours itself (its pptx skill, SBX2), so it reads each
 * theme's twelve scheme colours and fonts from a reference written from `themes.ts`, the one
 * source: `vitest -u` rewrites it when a theme changes (DSK3).
 */
function themesReference() {
  const lines = [
    "<!-- Adapted from Anthropic's theme-factory and pptx skills (anthropics/skills 1780c5e, Apache-2.0), changed for the code agent's decks: written from core/design/themes.ts by tests/agent/skills/design-skills.test.ts, never by hand. -->",
    "",
    "# Design: theme colours",
    "",
    "Each theme the `design` skill lists, with its fonts and its twelve Office scheme colours, as six hex digits. Use them as they are, never a colour of your own: `dk1` is body text on `lt1`; `dk2` is the dark ground of a cover, section or closing slide; `lt2` is a soft panel behind a table header or side column; `accent1` is the one accent and `accent2` to `accent6` follow it in charts; `hlink` and `folHlink` are links.",
    "",
  ];
  for (const id of themeIds) {
    const theme = themes.get(id);
    if (!theme) throw new Error(`no theme ${id}`);
    lines.push(
      `- \`${id}\` (${theme.name}; ${theme.mood.toLowerCase()}; headings ${theme.fonts.heading}, body ${theme.fonts.body}): ${schemeSlots.map((slot) => `${slot} ${theme.colors[slot]}`).join(", ")}`
    );
  }
  return `${lines.join("\n")}\n`;
}

describe("the core design skill", () => {
  it("stays within about 1,500 tokens, counted at 3.6 characters each (stricter than the 4 the root prompt uses)", () => {
    // o200k_base counts 1,243 tokens for this file today (4.0 characters each).
    expect(Math.ceil(core.length / 3.6)).toBeLessThanOrEqual(1500);
  });

  it("is always listed and every per-kind skill is deferred", () => {
    expect(core).not.toMatch(/^deferred:/mu);
    for (const name of deferred)
      expect(read(join(root, `${name}.md`))).toMatch(
        /^---\ndescription: "[^"]{40,}"\ndeferred: true\n---\n/u
      );
  });

  it("names every per-kind skill, so the model can load it by name", () => {
    for (const name of deferred) expect(core).toContain(`\`${name}\``);
  });

  it("lists exactly the themes the renderers take, in their order", () => {
    // From the "Themes:" line to the next heading.
    const from = core.indexOf("\nThemes:\n");
    const section = core.slice(from, core.indexOf("\n## ", from));
    const listed = [...section.matchAll(/^- `([a-z-]+)`: /gmu)].map(
      (match) => match[1]
    );
    expect(listed).toEqual([...themeIds]);
  });

  it("names every mode and density the spec takes", () => {
    for (const mode of designModes) expect(core).toContain(mode);
    for (const density of designDensities) expect(core).toContain(density);
  });
});

describe("one text, two agents", () => {
  it("keeps the code agent's copy byte-identical to the root agent's", () => {
    expect(readFileSync(join(code, "SKILL.md"), "utf8")).toBe(
      rootSkillFile("design")
    );
    for (const name of deferred)
      expect(readFileSync(join(code, "references", `${name}.md`), "utf8")).toBe(
        rootSkillFile(name)
      );
  });

  it("gives the code agent every theme's colours, written from themes.ts", async () => {
    await expect(themesReference()).toMatchFileSnapshot(
      `../../../${code}/references/themes.md`
    );
  });

  it("has no reference without a root skill but the theme colours and the verify pass, and no root design skill without a reference", () => {
    expect(readdirSync(join(code, "references")).toSorted()).toEqual(
      [
        ...deferred.map((name) => `${name}.md`),
        "themes.md",
        // Code agent only: the root agent's files are checked by the read-back lint (DLT9).
        "verify.md",
      ].toSorted()
    );
    // Each root skill is a module that takes its words from its seeds (registry batch 3).
    expect(
      readdirSync(root)
        .filter((file) => file.startsWith("design"))
        .toSorted()
    ).toEqual(
      ["design.ts", ...deferred.map((name) => `${name}.ts`)].toSorted()
    );
  });
});

/** The first comment line of a file, when it is an "Adapted from" line. */
const headerOf = (text: string) =>
  /^<!-- (Adapted from .+) -->$/mu.exec(text)?.[1] ?? "";

describe("where the words came from", () => {
  it("marks every adapted file with its source, licence and change in its first comment line", () => {
    const line =
      /^Adapted from (Impeccable|Anthropic's) .*\(.*Apache-2\.0.*\).*, changed for [a-z ]+/u;
    const unmarked = adapted.filter((file) => {
      const text = read(file);
      const header = headerOf(text);
      // The line is there, in that shape, and it is the first comment in the file.
      return !(
        line.test(header) &&
        text.indexOf("<!--") === text.indexOf(`<!-- ${header}`)
      );
    });
    expect(unmarked).toEqual([]);
  });

  it("takes wording from permissive sources only: AGPL and unlicensed sources are never named as one", () => {
    // Ideas from these were rewritten in our own words, if used at all (THIRD_PARTY_NOTICES.md).
    const ideasOnly =
      /guizang|banana-slides|PPTist|doc-coauthoring|aeslides|SlidesGen|ui-ux-pro-max/iu;
    expect(adapted.filter((file) => ideasOnly.test(read(file)))).toEqual([]);
    // MIT sources are named for ideas only, never as the source of wording.
    expect(
      adapted.filter((file) =>
        /ppt-master|frontend-slides/u.test(
          headerOf(read(file)).split(", changed for")[0] ?? ""
        )
      )
    ).toEqual([]);
  });

  it("never sends the model to Impeccable's engine, CLI or concept-seed", () => {
    const engine =
      /impeccable\.style|npx impeccable|impeccable (context|detect|live|generate)|concept-seed/iu;
    expect(adapted.filter((file) => engine.test(read(file)))).toEqual([]);
  });

  it("carries Impeccable's notice: the copyright, the repository and the commit", () => {
    const notice = read("licenses/impeccable-NOTICE.txt");
    expect(notice).toContain("Copyright 2025 Paul Bakaus");
    expect(notice).toContain("https://github.com/pbakaus/impeccable");
    expect(notice).toContain("acb4cfe14470b1fdf51e855431af618d936b7db8");
    expect(notice).toContain("skill-v4.9.1");
    const notices = read("THIRD_PARTY_NOTICES.md");
    expect(notices).toContain("licenses/impeccable-NOTICE.txt");
    expect(notices).toContain("1780c5e5a552fd4d1c9d6a7b0cab26b0c2bef064");
  });
});
