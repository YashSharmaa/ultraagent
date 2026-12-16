/**
 * The press ladder's two protocol rungs (wave 3c L, `core/browser/ladder.ts`), for an element the
 * selector rung could not press: one inside a closed shadow root, one whose readiness checks never
 * pass, one whose middle is covered or a gap.
 *
 * Both find the node itself by its ref through the pierced document, over the page's or the
 * cross-origin frame's own protocol session, scroll it into view, and ask the platform which node
 * is on top at a point (`DOM.getNodeForLocation`) before anything is sent. Only a point that hits
 * the node or something inside it is pressed, so nothing is ever clicked through what covers it.
 * `input` tries the middle of its box; `point` tries a fixed grid of points across each of its
 * boxes, middle first, and presses the first that hits. Either sends one click at one point, as
 * trusted input, with no path, jitter or pause: nothing shaped like a person's hand.
 *
 * Nothing a model wrote runs, nothing here reads a value, and nothing is kept past the call.
 */
import type { BrowserContext, CDPSession, Frame, Page } from "playwright-core";
import { z } from "zod";
import { inPageTargetOf, refAttribute } from "@core/ports/browser-page";
import type { TargetReading } from "@core/ports/browser-page";
import type { ActRung, RungOutcome } from "@core/ports/browser";

interface DomNode {
  readonly backendNodeId: number;
  readonly nodeName?: string | undefined;
  readonly attributes?: readonly string[] | undefined;
  readonly children?: readonly DomNode[] | undefined;
  readonly shadowRoots?: readonly DomNode[] | undefined;
}
const domNode: z.ZodType<DomNode> = z.lazy(() =>
  z.object({
    backendNodeId: z.number(),
    nodeName: z.string().optional(),
    attributes: z.array(z.string()).optional(),
    children: z.array(domNode).optional(),
    shadowRoots: z.array(domNode).optional(),
  })
);
const documentWire = z.object({ root: domNode });
const quadsWire = z.object({ quads: z.array(z.array(z.number())) });
const hitWire = z.object({ backendNodeId: z.number() });
const resolvedWire = z.object({ object: z.object({ objectId: z.string() }) });
const calledWire = z.object({
  result: z.object({ value: z.unknown().optional() }),
  exceptionDetails: z.unknown().optional(),
});
/** Our own program's result, of the shape it always returns. */
const targetWire = z.custom<TargetReading>(
  (value) =>
    z.object({ role: z.string(), name: z.string() }).safeParse(value).success
);

/** Across a box, as fractions of its width and height: the middle first, then out from it. */
const gridX = [0.5, 0.25, 0.75, 0.1, 0.9] as const;
const gridY = [0.5, 0.25, 0.75] as const;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function boxOf(quad: readonly number[]): Box | undefined {
  if (quad.length < 8) return undefined;
  const xs = [quad[0], quad[2], quad[4], quad[6]].map((x) => x ?? 0);
  const ys = [quad[1], quad[3], quad[5], quad[7]].map((y) => y ?? 0);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left;
  const height = Math.max(...ys) - top;
  return width >= 1 && height >= 1 ? { left, top, width, height } : undefined;
}

const attributeOf = (node: DomNode, name: string) => {
  const attributes = node.attributes ?? [];
  for (let pair = 0; pair + 1 < attributes.length; pair += 2) {
    if (attributes[pair] === name) return attributes[pair + 1];
  }
  return undefined;
};

/** Every node under this one, itself and its shadow roots included. */
function subtreeOf(top: DomNode, into: Set<number>) {
  const under: DomNode[] = [top];
  while (under.length > 0) {
    const node = under.pop();
    if (!node) break;
    into.add(node.backendNodeId);
    for (const shadow of node.shadowRoots ?? []) under.push(shadow);
    for (const child of node.children ?? []) under.push(child);
  }
}

/**
 * The node carrying this ref, and what a click on it may land on: every node under it, and its own
 * label (the one around it, or the one naming its id), since a click there is a click on it, as a
 * visually hidden checkbox under its label is pressed.
 */
function nodeOfRef(root: DomNode, ref: string) {
  const stack: { node: DomNode; label: DomNode | undefined }[] = [
    { node: root, label: undefined },
  ];
  const labelsFor = new Map<string, DomNode>();
  let found: { node: DomNode; label: DomNode | undefined } | undefined;
  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) break;
    const { node } = next;
    const isLabel = node.nodeName === "LABEL";
    const label = isLabel ? node : next.label;
    const named = isLabel ? attributeOf(node, "for") : undefined;
    if (named !== undefined) labelsFor.set(named, node);
    if (attributeOf(node, refAttribute) === ref) found = { node, label };
    for (const shadow of node.shadowRoots ?? [])
      stack.push({ node: shadow, label: undefined });
    for (const child of node.children ?? []) stack.push({ node: child, label });
  }
  if (!found) return undefined;
  const within = new Set<number>();
  subtreeOf(found.node, within);
  if (found.label) subtreeOf(found.label, within);
  const id = attributeOf(found.node, "id");
  const byFor = id === undefined ? undefined : labelsFor.get(id);
  if (byFor) subtreeOf(byFor, within);
  return { backendNodeId: found.node.backendNodeId, within };
}

export interface RungPlace {
  /** The page the click goes to, in its own pixels. */
  readonly page: Page;
  /** Where the element lives: the page itself, or a frame with a process of its own. */
  readonly target: Page | Frame;
  /** Where that target's pixels start on the page's screen. */
  readonly offset: { readonly x: number; readonly y: number };
  readonly viewport: { readonly width: number; readonly height: number };
}

export function newRungs(context: () => BrowserContext) {
  const sessions = new WeakMap<Page | Frame, Promise<CDPSession | undefined>>();
  const sessionFor = (target: Page | Frame) => {
    let found = sessions.get(target);
    if (!found) {
      // A frame in the page's own process has no session of its own: this fails, and the rung
      // is unreachable there, where the selector rung reaches everything but a closed root.
      found = context()
        .newCDPSession(target)
        .catch(() => undefined);
      sessions.set(target, found);
    }
    return found;
  };

  /**
   * Run one protocol rung on the element with this ref. Says `delivered` once a click went,
   * `covered` when every point tried hit something else, and `unreachable` when there is no node,
   * no box or no session. Nothing is sent before a point is known to hit it.
   */
  async function press(
    place: RungPlace,
    ref: string,
    rung: Exclude<ActRung, "dom">
  ): Promise<RungOutcome> {
    const session = await sessionFor(place.target);
    if (!session) return "unreachable";
    let points: { x: number; y: number }[];
    let within: ReadonlySet<number>;
    try {
      const { root } = documentWire.parse(
        await session.send("DOM.getDocument", { depth: -1, pierce: true })
      );
      const node = nodeOfRef(root, ref);
      if (!node) return "unreachable";
      within = node.within;
      await session
        .send("DOM.scrollIntoViewIfNeeded", {
          backendNodeId: node.backendNodeId,
        })
        .catch(() => undefined);
      const { quads } = quadsWire.parse(
        await session.send("DOM.getContentQuads", {
          backendNodeId: node.backendNodeId,
        })
      );
      const boxes = quads.flatMap((quad) => boxOf(quad) ?? []);
      points = boxes.flatMap((box, index) =>
        rung === "input"
          ? index === 0
            ? [{ x: box.left + box.width / 2, y: box.top + box.height / 2 }]
            : []
          : gridY.flatMap((fy) =>
              gridX.map((fx) => ({
                x: box.left + box.width * fx,
                y: box.top + box.height * fy,
              }))
            )
      );
    } catch {
      return "unreachable";
    }
    const onScreen = points.filter(({ x, y }) => {
      const screenX = x + place.offset.x;
      const screenY = y + place.offset.y;
      return (
        screenX >= 0 &&
        screenY >= 0 &&
        screenX < place.viewport.width &&
        screenY < place.viewport.height
      );
    });
    if (onScreen.length === 0) return "unreachable";
    /* oxlint-disable eslint/no-await-in-loop -- One point at a time, the first that hits is pressed. */
    for (const point of onScreen) {
      const hit = await session
        .send("DOM.getNodeForLocation", {
          x: Math.round(point.x),
          y: Math.round(point.y),
          includeUserAgentShadowDOM: true,
        })
        .then((answer) => hitWire.parse(answer).backendNodeId)
        .catch(() => undefined);
      if (hit !== undefined && within.has(hit)) {
        await place.page.mouse.click(
          point.x + place.offset.x,
          point.y + place.offset.y
        );
        return "delivered";
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return "covered";
  }

  /**
   * What a press of this ref would really hit, read by the same fixed program as any other target
   * but called on the node itself, for one no selector reaches, such as inside a closed shadow
   * root. Its name and the page's text are its own, so the commit gate reads it as it reads any.
   * Null when it is not there.
   */
  async function targetOf(
    target: Page | Frame,
    ref: string,
    maxText: number
  ): Promise<TargetReading | null> {
    const session = await sessionFor(target);
    if (!session) return null;
    const group = `oi-target-${ref}`;
    try {
      const { root } = documentWire.parse(
        await session.send("DOM.getDocument", { depth: -1, pierce: true })
      );
      const node = nodeOfRef(root, ref);
      if (!node) return null;
      const { object } = resolvedWire.parse(
        await session.send("DOM.resolveNode", {
          backendNodeId: node.backendNodeId,
          objectGroup: group,
        })
      );
      const called = calledWire.parse(
        await session.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: inPageTargetOf(),
          arguments: [{ value: { pointer: { ref }, maxText } }],
          returnByValue: true,
        })
      );
      if (called.exceptionDetails !== undefined) return null;
      const read = targetWire.safeParse(called.result.value);
      return read.success ? read.data : null;
    } catch {
      return null;
    } finally {
      await session
        .send("Runtime.releaseObjectGroup", { objectGroup: group })
        .catch(() => undefined);
    }
  }

  return { press, targetOf };
}

export type Rungs = ReturnType<typeof newRungs>;
