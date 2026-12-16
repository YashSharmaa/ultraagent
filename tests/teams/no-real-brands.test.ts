/**
 * No real company's design system ships in our themes or in anything a kit starts from (field
 * round 2, B9; TMK12). A kit is only ever learned from a file a team sends; what we ship is the
 * vetted table and made-up fixtures. The words are checked with comments taken out, since a
 * comment may name where a palette's idea came from, and the table's own fields are checked as
 * data.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { themes } from "@core/design/themes";

/** Companies and the design systems they publish, as a person would name them. */
const brands = [
  "google",
  "material design",
  "material you",
  "microsoft",
  "fluent",
  "apple",
  "human interface",
  "cupertino",
  "amazon",
  "aws",
  "meta",
  "facebook",
  "instagram",
  "whatsapp",
  "ibm",
  "carbon design",
  "salesforce",
  "lightning design",
  "shopify",
  "polaris",
  "atlassian",
  "github",
  "primer",
  "adobe",
  "spectrum",
  "uber",
  "base web",
  "pinterest",
  "gestalt",
  "airbnb",
  "stripe",
  "netflix",
  "spotify",
  "slack",
  "notion",
  "figma",
  "vercel",
  "geist",
  "ant design",
  "alibaba",
  "twitter",
  "linkedin",
  "hubspot",
  "canva",
  "dropbox",
  "zendesk",
  "samsung",
  "intel",
  "oracle",
  "sap",
  "tesla",
  "nike",
  "adidas",
  "coca-cola",
  "pepsi",
  "mckinsey",
  "deloitte",
  "accenture",
  "kpmg",
  "pwc",
  "goldman",
  "hsbc",
  "barclays",
  // A former product name (not a real brand), built here so this file does not carry it.
  ["inst", "inct"].join(""),
  "grok",
  "openai",
  "anthropic",
  "claude",
] as const;

const shipped = [
  "core/design/themes.ts",
  "core/design/color.ts",
  "core/teams/kit.ts",
  "core/teams/learn.ts",
  "core/teams/model.ts",
  "agent/lib/teams/kits.ts",
  "agent/lib/teams/skill.ts",
  "agent/skills/brand-kit.ts",
  "db/schema/teams.ts",
  "tests/helpers/brand-files.ts",
] as const;

function withoutComments(source: string) {
  return source
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//u.test(line))
    .join("\n")
    .replaceAll(/\s\/\/ .*$/gmu, "");
}

const named = (text: string) =>
  brands.filter((brand) =>
    new RegExp(
      `(^|[^a-z])${brand.replaceAll(" ", "[ -]")}($|[^a-z])`,
      "iu"
    ).test(text)
  );

describe("no real company's design system", () => {
  it("is in any field of the vetted themes", () => {
    for (const theme of themes.values()) {
      const fields = [
        theme.id,
        theme.name,
        theme.mood,
        theme.bestFor,
        theme.fonts.heading,
        theme.fonts.body,
      ];
      expect({ theme: theme.id, named: named(fields.join(" | ")) }).toEqual({
        theme: theme.id,
        named: [],
      });
    }
  });

  it("is in the code or fixtures a kit is made from", () => {
    for (const path of shipped) {
      expect({
        path,
        named: named(withoutComments(readFileSync(path, "utf8"))),
      }).toEqual({ path, named: [] });
    }
  });

  it("would be caught if one were added", () => {
    expect(named('{ id: "material-you", name: "Polaris blue" }')).toEqual([
      "material you",
      "polaris",
    ]);
    expect(named("Meta-data and metadata")).toEqual(["meta"]);
  });
});
