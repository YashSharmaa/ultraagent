import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { laneFixturesVariable, researchFolderAbove } from "../research-folder";

/** A made-up fixtures folder with made-up photos in it, and a checkout beside it. */
function tree() {
  const root = mkdtempSync(join(tmpdir(), "lane-fixtures-"));
  const fixtures = join(root, "fixtures");
  const photos = join(fixtures, "reaction-pictures");
  mkdirSync(photos, { recursive: true });
  writeFileSync(join(photos, "dog.jpg"), "made up");
  const checkout = join(root, "checkout");
  mkdirSync(checkout);
  return { fixtures, photos, checkout };
}

describe("a lane's fixtures folder", () => {
  it("is the folder LANE_FIXTURES_DIR names, absolute or from the checkout", () => {
    const { fixtures, photos, checkout } = tree();
    expect(
      researchFolderAbove(checkout, "reaction-pictures", "dog.jpg", {
        [laneFixturesVariable]: fixtures,
      })
    ).toEqual({ folder: photos, looked: [photos] });
    expect(
      researchFolderAbove(checkout, "reaction-pictures", "dog.jpg", {
        [laneFixturesVariable]: join("..", "fixtures"),
      })
    ).toEqual({ folder: photos, looked: [photos] });
  });

  it("finds nothing with the variable unset, and says what to set", () => {
    const { checkout } = tree();
    const found = researchFolderAbove(
      checkout,
      "reaction-pictures",
      "dog.jpg",
      {}
    );
    expect(found.folder).toBeUndefined();
    expect(found.looked).toEqual([
      `nowhere: set ${laneFixturesVariable} to a folder that holds ${join("reaction-pictures", "dog.jpg")}`,
    ]);
  });

  it("names the folder it looked in when the marker is not there", () => {
    const { checkout } = tree();
    const empty = mkdtempSync(join(tmpdir(), "lane-fixtures-none-"));
    const found = researchFolderAbove(
      checkout,
      "reaction-pictures",
      "dog.jpg",
      {
        [laneFixturesVariable]: empty,
      }
    );
    expect(found.folder).toBeUndefined();
    expect(found.looked).toEqual([join(empty, "reaction-pictures")]);
  });
});
