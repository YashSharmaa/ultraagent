// The mascot's studio (LND2): the page `pnpm site:render` (scripts/render-plush.ts) opens in a
// browser with a GPU to take the plush's still poses. It is never published: the landing page
// ships no WebGL since the growth plan's hero. Each pose draws the U and its dot with the same
// renderer and camera the live plush had (site/src/fur.ts, `plushScene`), lays the dot where the
// pose puts it (in front or behind, by its depth), tilts the whole by the page's roll, crops to
// what was drawn with a margin, and hands back one square PNG with its own alpha.

import { createFurBody, rotation } from "../fur.ts";
import { plushScene, project } from "../plush.ts";

/** One still pose. Angles in degrees; `dotAt` puts the dot somewhere of its own, in shares of the
 * stage from its top left (the 404's dot, fallen off), else it rests where the camera puts it. */
export interface Pose {
  readonly yaw: number;
  readonly pitch: number;
  readonly dotAt?: { readonly x: number; readonly y: number };
  /** The dot's spin and tumble, in degrees, so its fur does not look stamped. */
  readonly dotTurn: number;
  /** Margin round what was drawn, as a share of the crop's longer side. */
  readonly margin: number;
  /** The dot alone, with no U (the sign-up page's fur dot). */
  readonly dotOnly?: boolean;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const stage = 1200;

function waitUntil(ready: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const started = performance.now();
    const step = () => {
      if (ready()) resolve();
      else if (performance.now() - started > 20_000)
        reject(new Error("studio: the shaders never finished"));
      else requestAnimationFrame(step);
    };
    step();
  });
}

/** The smallest box holding every pixel with any alpha. */
function drawnBox(context: CanvasRenderingContext2D, size: number) {
  const { data } = context.getImageData(0, 0, size, size);
  let left = size;
  let top = size;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if ((data[(y * size + x) * 4 + 3] ?? 0) > 6) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) throw new Error("studio: the pose drew nothing");
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

async function render(pose: Pose) {
  const s = plushScene;
  const u = document.createElement("canvas");
  const ball = document.createElement("canvas");
  const body = createFurBody(u, {
    kind: "u",
    camera: {
      eye: [0, -s.distance, s.target + s.rise * s.distance],
      target: [0, 0, s.target],
      fovy: 2 * Math.atan(s.sensor / 2 / s.lens),
    },
    antialias: true,
  });
  const dot = createFurBody(ball, { kind: "ball", antialias: true });
  const dotSize = Math.round(stage * s.dotShare);
  body.resize(stage);
  dot.resize(dotSize * 2);
  await waitUntil(() => body.ready() && dot.ready());

  const scene = document.createElement("canvas");
  scene.width = stage;
  scene.height = stage;
  const context = scene.getContext("2d");
  if (!context) throw new Error("studio: no 2D canvas");
  const home = project(pose.yaw, s.dot, pose.pitch);
  const at = pose.dotAt ?? home;
  const behind = pose.dotAt === undefined && home.depth < -0.12;
  const near = pose.dotAt === undefined ? 1 + home.depth * 0.06 : 1;
  const width = dotSize * near;

  const drawDot = () => {
    dot.draw(
      rotation(radians(pose.dotTurn), radians(pose.dotTurn * 0.6)),
      16,
      0
    );
    context.drawImage(
      ball,
      at.x * stage - width / 2,
      at.y * stage - width / 2,
      width,
      width
    );
  };
  if (behind) drawDot();
  if (pose.dotOnly !== true) {
    body.draw(rotation(radians(pose.yaw), radians(s.lean + pose.pitch)), 16, 0);
    context.save();
    context.translate(stage / 2, stage / 2);
    context.rotate(radians(s.roll));
    context.drawImage(u, -stage / 2, -stage / 2, stage, stage);
    context.restore();
  }
  if (!behind) drawDot();

  const box = drawnBox(context, stage);
  const side = Math.max(box.width, box.height);
  const square = Math.round(side * (1 + pose.margin * 2));
  const out = document.createElement("canvas");
  out.width = square;
  out.height = square;
  out
    .getContext("2d")
    ?.drawImage(
      scene,
      box.left,
      box.top,
      box.width,
      box.height,
      Math.round((square - box.width) / 2),
      Math.round((square - box.height) / 2),
      box.width,
      box.height
    );
  return out.toDataURL("image/png");
}

Object.assign(globalThis, { renderPose: render });
