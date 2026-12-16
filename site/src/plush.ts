// The plush: the mark's U and its lifted dot, made soft (face round, decisions FCW22 to FCW25,
// FCM3 to FCM9). Since the growth plan's landing page (LND2, 2026-11-30) it is the brand's mascot,
// small, and no longer the hero's live art: the landing page ships no WebGL. Its pictures are
// still poses taken from the same renderer (site/src/fur.ts) by `pnpm site:render`
// (scripts/render-plush.ts, through site/src/plush/studio.ts); this file holds the camera and the
// one projection they are posed through, which `pnpm brand:render` shares.

/** The plush's camera and lean. The numbers were first set by the offline Blender scene the early
 * stills came from; since FCF9 the renderer is the only source, and its poses are taken from it by
 * `pnpm site:render` (scripts/render-plush.ts). */
export const plushScene = {
  /** The turn the mascot's face pose shows, in degrees: three-quarters on, the orange showing. */
  stillYaw: 330,
  /** Degrees the U leans back, the camera's distance, height and lens. */
  lean: 10,
  distance: 7.4,
  target: 0.12,
  rise: 0.12,
  lens: 80,
  sensor: 36,
  /** Where the dot rests, in the U's own space: above the short stroke. */
  dot: { x: 0.56, y: 0, z: 0.88 },
  /** The lean the page gives the whole picture (the still and the canvas), in degrees. */
  roll: -7,
  /** The dot's width as a share of the stage. */
  dotShare: 0.12,
} as const;

interface Point {
  x: number;
  y: number;
  depth: number;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * Where a point of the U's own space lands in the picture, as shares of the square frame from
 * its top left, with the page's roll applied, and how near the camera it is (positive is nearer
 * than the U's axis). The same camera the live renderer draws through; `pitch` adds to the lean.
 */
export function project(
  yaw: number,
  local: { x: number; y: number; z: number } = plushScene.dot,
  pitch = 0
): Point {
  const s = plushScene;
  const turn = radians(yaw);
  // The U turns about its own upright axis, then leans back with its pivot.
  const x1 = local.x * Math.cos(turn) - local.y * Math.sin(turn);
  const y1 = local.x * Math.sin(turn) + local.y * Math.cos(turn);
  const z1 = local.z;
  const lean = radians(s.lean + pitch);
  const world = {
    x: x1,
    y: y1 * Math.cos(lean) - z1 * Math.sin(lean),
    z: y1 * Math.sin(lean) + z1 * Math.cos(lean),
  };
  const camera = { x: 0, y: -s.distance, z: s.target + s.rise * s.distance };
  const ahead = { x: 0, y: s.distance, z: s.target - camera.z };
  const length = Math.hypot(ahead.y, ahead.z);
  const forward = { y: ahead.y / length, z: ahead.z / length };
  const up = { y: -forward.z, z: forward.y };
  const v = {
    x: world.x - camera.x,
    y: world.y - camera.y,
    z: world.z - camera.z,
  };
  const depth = v.y * forward.y + v.z * forward.z;
  const tan = s.sensor / 2 / s.lens;
  const across = v.x / (depth * tan);
  const upward = (v.y * up.y + v.z * up.z) / (depth * tan);
  // The page's roll turns the picture about its centre.
  const roll = radians(s.roll);
  const rx = across * Math.cos(roll) - upward * Math.sin(roll);
  const ry = across * Math.sin(roll) + upward * Math.cos(roll);
  return { x: 0.5 + rx / 2, y: 0.5 - ry / 2, depth: -world.y };
}
