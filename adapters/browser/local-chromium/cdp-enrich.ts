/**
 * The platform's own facts about a page, gathered over the debugging protocol for each target (the
 * page, and each cross-origin frame in its own process) and handed to our reader, `readPage` in
 * `core/ports/browser-page.ts`, which merges them into its own refs (wave 3c K, decision SE1):
 * - `DOMSnapshot.captureSnapshot`: which nodes answer a click through a script's listener;
 * - `DOM.getDocument` with pierce: every closed shadow root, by its host;
 * - `Accessibility.getFullAXTree`: Chrome's own role and name, for a control our markup rules miss
 *   or cannot name, and the whole outline for the `ax` see channel.
 * Each fact names a node by its backendNodeId. That is resolved to the live node and passed to the
 * fixed reader program as an argument, so the refs, the compact format and every secret rule stay
 * the reader's own, and nothing a model wrote runs.
 *
 * The idea is Browser Use 0.13.14's enhanced DOM tree (`browser_use/dom/service.py`, MIT, commit
 * b49a68e4), and the protocol is Chrome's own; no code is ported. Unlike the in-page reader, these
 * facts cross into this process, so live values are stripped the moment they arrive (`strip`):
 * a field's value from the snapshot and every node's value from the accessibility tree. Nothing
 * here is stored, logged or traced; it lives for one read.
 */
import type { BrowserContext, CDPSession, Frame, Page } from "playwright-core";
import { z } from "zod";
import { inPageEnriched, refAttribute } from "@core/ports/browser-page";
import type {
  EnrichedLayout,
  PageReading,
  ReadPageOptions,
} from "@core/ports/browser-page";

/** Roles a person can use, as the accessibility tree names them. */
const usableRoles: ReadonlySet<string> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "option",
  "combobox",
  "switch",
  "slider",
  "spinbutton",
  "searchbox",
  "textbox",
  "treeitem",
]);

/** Roles that hold what a person typed or chose: their insides are never read as text. */
const fieldRoles: ReadonlySet<string> = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
  "slider",
  "listbox",
]);

/** Roles our markup rules already match through a role attribute. */
const ruleRoles: ReadonlySet<string> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "option",
  "combobox",
  "switch",
  "slider",
  "spinbutton",
  "searchbox",
  "textbox",
  "treeitem",
]);

/** Elements whose name comes from what they hold or a label, never from the accessibility tree. */
const fieldTags: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Bounds on what one read hands the page, whatever the page holds. */
const maxClickables = 150;
const maxAxNames = 100;
const maxAxRoles = 100;
const maxOutlineElements = 300;
const maxOutlineTexts = 1500;

/** The facts about one target, by backendNodeId, with no value of any field in them. */
export interface TargetFacts {
  readonly document: number;
  readonly clickable: readonly number[];
  readonly closed: readonly (readonly [number, number])[];
  readonly axNames: readonly (readonly [number, string])[];
  readonly axRoles: readonly (readonly [number, string])[];
  readonly outline: readonly {
    readonly depth: number;
    readonly text?: string | undefined;
    readonly role?: string | undefined;
    readonly node?: number | undefined;
  }[];
}

const rare = z.object({ index: z.array(z.number()) });
const rareStrings = z.object({
  index: z.array(z.number()),
  value: z.array(z.number()),
});

/**
 * What is read of `DOMSnapshot.captureSnapshot`. Every key not named here is dropped by the parse,
 * `inputValue`, `textValue`, `inputChecked` and `optionSelected` among them; the two that point
 * into the string table are parsed only so `strip` can blank what they point at.
 */
const snapshotWire = z.object({
  strings: z.array(z.string()),
  documents: z.array(
    z.object({
      nodes: z.object({
        parentIndex: z.array(z.number()).optional(),
        nodeType: z.array(z.number()).optional(),
        nodeName: z.array(z.number()).optional(),
        nodeValue: z.array(z.number()).optional(),
        backendNodeId: z.array(z.number()).optional(),
        attributes: z.array(z.array(z.number())).optional(),
        isClickable: rare.optional(),
        inputValue: rareStrings.optional(),
        textValue: rareStrings.optional(),
      }),
    })
  ),
});
type Snapshot = z.infer<typeof snapshotWire>;

/** What is read of an accessibility node. Its `value`, and every other property, is dropped. */
const axWire = z.object({
  nodes: z.array(
    z.object({
      nodeId: z.string(),
      parentId: z.string().optional(),
      childIds: z.array(z.string()).optional(),
      ignored: z.boolean(),
      // A value that is not words (a number, a state) reads as none.
      role: z.object({ value: z.string().catch("") }).optional(),
      name: z.object({ value: z.string().catch("") }).optional(),
      backendDOMNodeId: z.number().optional(),
    })
  ),
});

interface DomNode {
  readonly backendNodeId: number;
  readonly attributes?: readonly string[] | undefined;
  readonly shadowRootType?: string | undefined;
  readonly children?: readonly DomNode[] | undefined;
  readonly shadowRoots?: readonly DomNode[] | undefined;
}
const domNode: z.ZodType<DomNode> = z.lazy(() =>
  z.object({
    backendNodeId: z.number(),
    attributes: z.array(z.string()).optional(),
    shadowRootType: z.string().optional(),
    children: z.array(domNode).optional(),
    shadowRoots: z.array(domNode).optional(),
  })
);
const documentWire = z.object({ root: domNode });
const resolvedWire = z.object({
  object: z.object({ objectId: z.string().optional() }),
});
/** Our own program's result, of the shape it always returns. */
const readingMarks = z.object({
  tree: z.string(),
  elements: z.array(z.unknown()),
});
const readingWire = z.custom<PageReading>(
  (value) => readingMarks.safeParse(value).success
);
const calledWire = z.object({
  result: z.object({ value: z.unknown().optional() }),
  exceptionDetails: z.unknown().optional(),
});
const quadsWire = z.object({ quads: z.array(z.array(z.number())) });

/** An accessibility property's words, or none. */
function wordOf(property: { readonly value: string } | undefined) {
  return property?.value ?? "";
}

/**
 * Live values out, before anything else reads them. The parse has already dropped every value
 * key; the strings a field's value or a textarea's text point at are blanked, and so is every
 * `value` attribute, so a password, a card number or a one-time code typed into the page never
 * leaves this function. The snapshot is changed in place and handed back.
 */
function strip(snapshot: Snapshot): Snapshot {
  const { strings } = snapshot;
  const valueName = strings.indexOf("value");
  for (const document of snapshot.documents) {
    const { nodes } = document;
    for (const held of [nodes.inputValue, nodes.textValue]) {
      for (const index of held?.value ?? []) {
        if (index >= 0 && index < strings.length) strings[index] = "";
      }
    }
    delete nodes.inputValue;
    delete nodes.textValue;
    for (const pairs of nodes.attributes ?? []) {
      for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
        const valueAt = pairs[pair + 1] ?? -1;
        if (pairs[pair] === valueName && valueAt >= 0) strings[valueAt] = "";
      }
    }
  }
  return snapshot;
}

/** One document's nodes, indexed by backendNodeId, with their tag, attributes and text. */
function indexSnapshot(snapshot: Snapshot) {
  const { strings } = snapshot;
  const document = snapshot.documents[0];
  const nodes = document?.nodes;
  const backend = nodes?.backendNodeId ?? [];
  const at = new Map<number, number>();
  for (const [index, id] of backend.entries()) at.set(id, index);
  const parents = nodes?.parentIndex ?? [];
  const types = nodes?.nodeType ?? [];
  const values = nodes?.nodeValue ?? [];
  const names = nodes?.nodeName ?? [];
  // Inside a picture: a title in an svg is the picture's own label, not text the markup names
  // its control by, so it does not count as text here. Parents come before their children.
  const inPicture = Array.from({ length: backend.length }, () => false);
  for (let index = 0; index < backend.length; index += 1) {
    const parent = parents[index] ?? -1;
    inPicture[index] =
      (strings[names[index] ?? -1] ?? "").toUpperCase() === "SVG" ||
      (parent >= 0 && inPicture[parent] === true);
  }
  // Whether a node holds any text of its own, at any depth.
  const holdsText = Array.from({ length: backend.length }, () => false);
  for (let index = backend.length - 1; index >= 0; index -= 1) {
    if (
      types[index] === 3 &&
      !inPicture[index] &&
      (strings[values[index] ?? -1] ?? "").trim()
    ) {
      holdsText[index] = true;
    }
    const parent = parents[index] ?? -1;
    if (holdsText[index] && parent >= 0) holdsText[parent] = true;
  }
  const tagOf = (index: number) =>
    (strings[nodes?.nodeName?.[index] ?? -1] ?? "").toUpperCase();
  const attributesOf = (index: number) => {
    const pairs = nodes?.attributes?.[index] ?? [];
    const found = new Map<string, string>();
    for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
      found.set(
        (strings[pairs[pair] ?? -1] ?? "").toLowerCase(),
        strings[pairs[pair + 1] ?? -1] ?? ""
      );
    }
    return found;
  };
  const clickable = (nodes?.isClickable?.index ?? []).filter(
    (index) => index >= 0 && index < backend.length
  );
  return { at, types, holdsText, tagOf, attributesOf, clickable, backend };
}

/** Whether our markup rules alone already read this element as a control. */
function matchedByRules(tag: string, attributes: ReadonlyMap<string, string>) {
  if (tag === "A") return attributes.has("href");
  if (tag === "INPUT") {
    return (attributes.get("type") ?? "").toLowerCase() !== "hidden";
  }
  if (["BUTTON", "SELECT", "TEXTAREA", "SUMMARY"].includes(tag)) return true;
  const role = (attributes.get("role") ?? "").split(/\s+/u)[0] ?? "";
  if (ruleRoles.has(role)) return true;
  if (role === "gridcell" && attributes.has("tabindex")) return true;
  const editable = attributes.get("contenteditable");
  return editable === "" || editable === "true";
}

/** Every closed shadow root in a document, by host, not crossing into frames. */
function closedRootsOf(root: DomNode) {
  const found: [number, number][] = [];
  const stack: DomNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    for (const shadow of node.shadowRoots ?? []) {
      if (shadow.shadowRootType === "closed") {
        found.push([node.backendNodeId, shadow.backendNodeId]);
      }
      stack.push(shadow);
    }
    // A frame's document is its own target or its own read: never walked from here.
    for (const child of node.children ?? []) stack.push(child);
  }
  return found;
}

/** The facts the reader needs, gathered at once, values stripped. */
export async function gatherFacts(
  session: CDPSession,
  wantOutline: boolean
): Promise<TargetFacts> {
  const [rawSnapshot, rawTree, rawAx] = await Promise.all([
    session.send("DOMSnapshot.captureSnapshot", { computedStyles: [] }),
    session.send("DOM.getDocument", { depth: -1, pierce: true }),
    session.send("Accessibility.getFullAXTree", {}),
  ]);
  const snapshot = indexSnapshot(strip(snapshotWire.parse(rawSnapshot)));
  const ax = axWire.parse(rawAx).nodes;
  const tree = documentWire.parse(rawTree);

  const clickable: number[] = [];
  for (const index of snapshot.clickable) {
    if (clickable.length >= maxClickables) break;
    const tag = snapshot.tagOf(index);
    if (["HTML", "BODY", "LABEL", "OPTION"].includes(tag)) continue;
    if (matchedByRules(tag, snapshot.attributesOf(index))) continue;
    const id = snapshot.backend[index];
    if (id !== undefined) clickable.push(id);
  }

  const axNames: [number, string][] = [];
  const axRoles: [number, string][] = [];
  for (const node of ax) {
    const role = wordOf(node.role);
    const id = node.backendDOMNodeId;
    if (node.ignored || id === undefined || !usableRoles.has(role)) continue;
    const index = snapshot.at.get(id);
    if (index === undefined || snapshot.types[index] !== 1) continue;
    const tag = snapshot.tagOf(index);
    const attributes = snapshot.attributesOf(index);
    if (!matchedByRules(tag, attributes) && axRoles.length < maxAxRoles) {
      axRoles.push([id, role]);
    }
    const name = wordOf(node.name).trim();
    if (
      name !== "" &&
      !fieldTags.has(tag) &&
      !fieldRoles.has(role) &&
      !snapshot.holdsText[index] &&
      !attributes.has("aria-label") &&
      axNames.length < maxAxNames
    ) {
      axNames.push([id, name]);
    }
  }

  const outline: TargetFacts["outline"][number][] = [];
  if (wantOutline) {
    const byId = new Map(ax.map((node) => [node.nodeId, node]));
    let elements = 0;
    let texts = 0;
    const rootNode = ax.find((node) => node.parentId === undefined) ?? ax[0];
    // Depth first, in the tree's own order, with a stack so a deep page cannot overflow it.
    const stack: { id: string; depth: number; inControl: boolean }[] = rootNode
      ? [{ id: rootNode.nodeId, depth: 0, inControl: false }]
      : [];
    while (stack.length > 0) {
      const next = stack.pop();
      if (!next) break;
      const node = byId.get(next.id);
      if (!node) continue;
      const role = wordOf(node.role);
      const children = (node.childIds ?? []).toReversed();
      if (role === "InlineTextBox" || role === "Iframe") continue;
      if (!node.ignored && role === "StaticText") {
        const text = wordOf(node.name);
        if (!next.inControl && text.trim() !== "" && texts < maxOutlineTexts) {
          outline.push({ depth: next.depth, text });
          texts += 1;
        }
        continue;
      }
      if (
        !node.ignored &&
        usableRoles.has(role) &&
        node.backendDOMNodeId !== undefined &&
        elements < maxOutlineElements
      ) {
        outline.push({
          depth: next.depth,
          node: node.backendDOMNodeId,
          role,
        });
        elements += 1;
        if (fieldRoles.has(role)) continue;
        for (const child of children) {
          stack.push({ id: child, depth: next.depth + 1, inControl: true });
        }
        continue;
      }
      if (fieldRoles.has(role)) continue;
      for (const child of children) {
        stack.push({
          id: child,
          depth: next.depth,
          inControl: next.inControl,
        });
      }
    }
  }

  return {
    document: tree.root.backendNodeId,
    clickable,
    closed: closedRootsOf(tree.root),
    axNames,
    axRoles,
    outline,
  };
}

/**
 * Read one target with its facts: each node resolved to the live one, all of them handed to the
 * reader program as arguments on the document, and every handle let go after.
 */
async function readWithFacts(
  session: CDPSession,
  facts: TargetFacts,
  options: ReadPageOptions,
  outline: boolean,
  group: string
): Promise<PageReading> {
  const ids = [
    ...facts.clickable,
    ...facts.closed.flat(),
    ...facts.axNames.map(([id]) => id),
    ...facts.axRoles.map(([id]) => id),
    ...(outline
      ? facts.outline.flatMap((item) =>
          item.node === undefined ? [] : [item.node]
        )
      : []),
  ];
  const layout: EnrichedLayout = {
    clickable: facts.clickable.length,
    closed: facts.closed.length,
    axNames: facts.axNames.map(([, name]) => name),
    axRoles: facts.axRoles.map(([, role]) => role),
    outline: outline
      ? facts.outline.map((item) => ({
          depth: item.depth,
          text: item.text,
          role: item.role,
          node: item.node !== undefined,
        }))
      : undefined,
  };
  try {
    const resolve = (backendNodeId: number) =>
      session
        .send("DOM.resolveNode", { backendNodeId, objectGroup: group })
        .then((resolved) => resolvedWire.parse(resolved).object.objectId)
        .catch(() => undefined);
    const [document, ...handles] = await Promise.all([
      resolve(facts.document),
      ...ids.map(resolve),
    ]);
    if (document === undefined) throw new Error("the document is gone");
    const raw = await session.send("Runtime.callFunctionOn", {
      objectId: document,
      functionDeclaration: inPageEnriched(),
      arguments: [
        { value: options },
        { value: layout },
        ...handles.map((objectId) =>
          objectId === undefined ? { value: null } : { objectId }
        ),
      ],
      returnByValue: true,
    });
    const called = calledWire.parse(raw);
    if (called.exceptionDetails !== undefined) {
      throw new Error("the reader failed");
    }
    return readingWire.parse(called.result.value);
  } finally {
    await session
      .send("Runtime.releaseObjectGroup", { objectGroup: group })
      .catch(() => undefined);
  }
}

/**
 * The page or frame's own session, opened once and kept for as long as it lives. A same-process
 * frame has none of its own, and is read by the plain reader.
 */
export function newEnricher(context: () => BrowserContext) {
  const sessions = new WeakMap<Page | Frame, Promise<CDPSession | undefined>>();
  let reads = 0;
  const sessionFor = (target: Page | Frame) => {
    let found = sessions.get(target);
    if (!found) {
      found = context()
        .newCDPSession(target)
        .catch(() => undefined);
      sessions.set(target, found);
    }
    return found;
  };
  return {
    /**
     * The target read with the platform's facts, or undefined when it has no session of its own
     * or the protocol failed, so the caller reads it the plain way.
     */
    async read(
      target: Page | Frame,
      options: ReadPageOptions,
      outline: boolean
    ): Promise<{ reading: PageReading; ms: number } | undefined> {
      const started = performance.now();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A stale session is replaced once.
        const session = await sessionFor(target);
        if (!session) return undefined;
        reads += 1;
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- The facts come before the read.
          const facts = await gatherFacts(session, outline);
          // oxlint-disable-next-line eslint/no-await-in-loop -- One read, then done.
          const reading = await readWithFacts(
            session,
            facts,
            options,
            outline,
            `oi-read-${String(reads)}`
          );
          return { reading, ms: performance.now() - started };
        } catch {
          // A session that went with its target is opened again, once.
          sessions.delete(target);
          // oxlint-disable-next-line eslint/no-await-in-loop -- Let the dead one go first.
          await session.detach().catch(() => undefined);
        }
      }
      return undefined;
    },

    /**
     * Where to press an element a selector cannot reach, such as one inside a closed shadow root:
     * the middle of its rendered box, in the target's own pixels, found by its ref through the
     * pierced document. For the action ladder's coordinate rung (wave 3c L). Undefined when it
     * is not there or has no box.
     */
    async pointOfRef(
      target: Page | Frame,
      ref: string
    ): Promise<{ x: number; y: number } | undefined> {
      const session = await sessionFor(target);
      if (!session) return undefined;
      try {
        const { root } = documentWire.parse(
          await session.send("DOM.getDocument", { depth: -1, pierce: true })
        );
        const stack: DomNode[] = [root];
        let found: DomNode | undefined;
        while (stack.length > 0 && !found) {
          const node = stack.pop();
          if (!node) break;
          const attributes = node.attributes ?? [];
          for (let pair = 0; pair + 1 < attributes.length; pair += 2) {
            if (
              attributes[pair] === refAttribute &&
              attributes[pair + 1] === ref
            ) {
              found = node;
            }
          }
          for (const shadow of node.shadowRoots ?? []) stack.push(shadow);
          for (const child of node.children ?? []) stack.push(child);
        }
        if (!found) return undefined;
        const { quads } = quadsWire.parse(
          await session.send("DOM.getContentQuads", {
            backendNodeId: found.backendNodeId,
          })
        );
        const quad = quads[0];
        if (!quad || quad.length < 8) return undefined;
        const xs = [quad[0], quad[2], quad[4], quad[6]].map((x) => x ?? 0);
        const ys = [quad[1], quad[3], quad[5], quad[7]].map((y) => y ?? 0);
        return {
          x: xs.reduce((sum, x) => sum + x, 0) / 4,
          y: ys.reduce((sum, y) => sum + y, 0) / 4,
        };
      } catch {
        return undefined;
      }
    },
  };
}

export type Enricher = ReturnType<typeof newEnricher>;
