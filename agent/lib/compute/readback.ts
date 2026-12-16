/**
 * The code agent's `read_file`, with every picture sized before the model sees it (decisions HX91
 * and HX120; S-LEAK-6; plan 3 "read-back sizing"). Eve shows a model a picture only up to 3 MiB and
 * 8,000 px a side, and otherwise refuses with a note, so a chart drawn at 300 dpi was invisible to
 * the agent that drew it, and a HEIC photo of theirs was "a binary file". Here such a picture is
 * made smaller first, on a reference coding harness's sizing ladder (its `media.rs`; the ladder is
 * rebuilt here, not copied): into a 2,000 px box and under the
 * wire's ceiling, and then under one read's budget of 25,000 tokens, worked from the original
 * pixels each time. The model is told the original's size and how to scale a position back.
 *
 * It fails closed. Untrusted pixels are decoded inside the job's own machine, under gVisor, by
 * Pillow with its pixel cap set before it decodes, never by a decoder in our process; only where the
 * machine cannot do it does our media port, which reads the size from the header before any decoder
 * holds a pixel. Whatever made the copy, our own code then reads the copy's header and size and
 * shows it only when both are inside the box and the budget, as the machine said: a copy that is
 * not, a ladder that ends over the budget (where the reference harness sends its last step anyway), a picture
 * past the pixel cap and one that cannot be opened each come back as a line saying so. Raw bytes
 * never pass the bound. How many pictures ride on one model call is bounded where every call is
 * shaped (`core/ports/llm-route/model.ts`, `read_file` pictures).
 */
import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import { defineTool } from "eve/tools";
import { readFile } from "eve/tools/read_file";
import type {
  ReadFileToolInput,
  ReadFileToolOutput,
} from "eve/tools/read_file";
import { z } from "zod";
import { declaredImageSize, sniffMedia } from "@core/media/sniff";
import { scanForCards } from "@core/safety/card-guard";
import { turnAttributes } from "../messaging/attributes";
import { taskWorkerIdentity } from "../orchestration/identity";
import { turnStack } from "../turn-stack";
import { oneResult } from "@agent/subagents/code-agent/lib/final";
import { noteComputeFile } from "./file-metrics";

/** One read's budget in tokens, and what it buys: 8 base64 characters a token, 3 bytes per 4. */
const readTokens = 25_000;

const readbackLimits = {
  /** The pixel box: above the ~1,568 px providers scale to, so detail is kept where it is cheap. */
  boxPx: 2000,
  /** The raw bytes whose base64 fits a provider's 5 MiB ceiling for one picture. */
  wireBytes: (5 * 1024 * 1024 * 3) / 4,
  /** What one picture may cost to read: 150,000 bytes, so one chart never eats the context. */
  budgetBytes: (readTokens * 8 * 3) / 4,
  /** Past this, a picture is not decoded at all. A 200 MP photo fits; a bomb does not. */
  maxPixels: 220_000_000,
  /** As much of a file as its header is looked for in, before anything decodes it. */
  headBytes: 256 * 1024,
  resizeMs: 30_000,
} as const;

/** The pictures eve passes to a model as they are; anything else is re-encoded first. */
const wireTypes: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** Where sized copies go: beside eve's own attachments, gone with the machine. */
const readbackFolder = ".eve/readback";

type ToolContext = Parameters<Parameters<typeof defineTool>[0]["execute"]>[1];
type Sandbox = Awaited<ReturnType<ToolContext["getSandbox"]>>;

function shellQuoted(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The ladder, in Python inside the machine, with no site packages of the job's own and the pixel
 * cap set before anything is decoded. A HEIC photo Pillow cannot identify goes through libheif's
 * own `heif-dec` first, a separate program, as the image's `convert.py` does (pillow-heif is on the
 * image's never list). The picture is turned upright as its owner sees it, then:
 *
 * 1. for the wire (the reference harness's `maybe_resize_and_downsample`): at full size if any encoding of it
 *    fits, PNG for flat pictures and JPEG at 80, 60, 40 and 20; else scaled into the box, in kind,
 *    as a 216-colour PNG, then JPEG down the same qualities; else 1,000 px wide at 20;
 * 2. for the read's budget (its `read_image_with_token_budget`), when that is still over, from the
 *    original pixels again: scaled to 100, 75, 50 and 25 per cent within the box, a 64-colour PNG
 *    in 800 px, JPEG at 50 in 600 px, JPEG at 20 in 400 px, and nothing at all past that.
 *
 * A machine without Pillow or `heif-dec` says `missing`. It prints one line of JSON and nothing of
 * the picture.
 */
const ladderScript = String.raw`import io, json, math, os, subprocess, sys, tempfile
heif_brands = (b'heic', b'heix', b'hevc', b'hevx', b'heim', b'heis', b'hevm', b'hevs', b'mif1', b'msf1')
class Refused(Exception):
    pass
def heif_copy(source, scratch):
    with open(source, 'rb') as start:
        head = start.read(12)
    if head[4:8] != b'ftyp' or head[8:12] not in heif_brands:
        return None
    copy = os.path.join(scratch, 'photo.png')
    try:
        done = subprocess.run(['heif-dec', source, copy], capture_output=True, timeout=120)
    except FileNotFoundError:
        raise ImportError('heif-dec')
    return copy if done.returncode == 0 and os.path.exists(copy) else None
def size(source, base, box, wire, budget, cap):
    from PIL import Image, ImageOps, UnidentifiedImageError
    Image.MAX_IMAGE_PIXELS = cap
    def fit(image, width, height):
        if image.width <= width and image.height <= height:
            return image
        copy = image.copy()
        copy.thumbnail((max(1, width), max(1, height)), Image.LANCZOS)
        return copy
    def png(image, colours=None):
        if colours is not None:
            image = image.quantize(colors=colours, method=Image.Quantize.FASTOCTREE)
        out = io.BytesIO()
        image.save(out, 'PNG', optimize=True)
        return out.getvalue()
    def jpeg(image, quality):
        if image.mode == 'RGBA':
            flat = Image.new('RGB', image.size, (255, 255, 255))
            flat.paste(image, mask=image.getchannel('A'))
            image = flat
        out = io.BytesIO()
        image.save(out, 'JPEG', quality=quality, optimize=True)
        return out.getvalue()
    with tempfile.TemporaryDirectory() as scratch:
        from_heif = False
        try:
            image = Image.open(source)
        except Image.DecompressionBombError:
            raise Refused('too_many_pixels')
        except UnidentifiedImageError:
            copy = heif_copy(source, scratch)
            if copy is None:
                raise
            image = Image.open(copy)
            from_heif = True
        with image:
            width, height = image.size
            if width * height > cap:
                raise Refused('too_many_pixels')
            kind = image.format
            turned = image.getexif().get(0x0112, 1) in (5, 6, 7, 8)
            upright = (height, width) if turned else (width, height)
            clear = image.mode in ('RGBA', 'LA', 'PA') or (image.mode == 'P' and 'transparency' in image.info)
            image.draft('RGB', (box, box))
            pixels = ImageOps.exif_transpose(image).convert('RGBA' if clear else 'RGB')
    flat = clear or (kind in ('PNG', 'GIF', 'BMP') and not from_heif)
    def in_kind(image):
        return ('png', png(image)) if flat else ('jpeg', jpeg(image, 80))
    def for_the_wire():
        if pixels.width <= box and pixels.height <= box:
            if flat:
                encoded = png(pixels)
                if len(encoded) <= wire:
                    return pixels, 'png', encoded, 'full'
            for quality in (80, 60, 40, 20):
                encoded = jpeg(pixels, quality)
                if len(encoded) <= wire:
                    return pixels, 'jpeg', encoded, 'full_quality'
        scaled = fit(pixels, box, box)
        form, encoded = in_kind(scaled)
        if len(encoded) <= wire:
            return scaled, form, encoded, 'box'
        if flat:
            encoded = png(scaled, 216)
            if len(encoded) <= wire:
                return scaled, 'png', encoded, 'box_palette'
        for quality in (80, 60, 40, 20):
            encoded = jpeg(scaled, quality)
            if len(encoded) <= wire:
                return scaled, 'jpeg', encoded, 'box_quality'
        smaller = fit(scaled, 1000, 1 << 30)
        return smaller, 'jpeg', jpeg(smaller, 20), 'last_resort'
    def for_the_budget():
        for percent in (100, 75, 50, 25):
            scaled = fit(pixels, min(math.ceil(pixels.width * percent / 100), box), min(math.ceil(pixels.height * percent / 100), box))
            form, encoded = ('png', png(scaled, 216)) if flat else in_kind(scaled)
            if len(encoded) <= budget:
                return scaled, form, encoded, 'budget_' + str(percent)
        if flat:
            scaled = fit(pixels, 800, 800)
            encoded = png(scaled, 64)
            if len(encoded) <= budget:
                return scaled, 'png', encoded, 'budget_palette'
        for side, quality in ((600, 50), (400, 20)):
            scaled = fit(pixels, side, side)
            encoded = jpeg(scaled, quality)
            if len(encoded) <= budget:
                return scaled, 'jpeg', encoded, 'budget_' + str(side)
        raise Refused('too_large')
    shown, form, encoded, step = for_the_wire()
    if len(encoded) > budget:
        shown, form, encoded, step = for_the_budget()
    if shown.width > box or shown.height > box or len(encoded) > budget:
        raise Refused('too_large')
    with open(base + ('.png' if form == 'png' else '.jpg'), 'wb') as out:
        out.write(encoded)
    return {'ok': True, 'width': upright[0], 'height': upright[1], 'shownWidth': shown.width, 'shownHeight': shown.height, 'png': form == 'png', 'bytes': len(encoded), 'step': step}
try:
    print(json.dumps(size(sys.argv[1], sys.argv[2], *(int(value) for value in sys.argv[3:7]))))
except ImportError:
    print(json.dumps({'ok': False, 'why': 'missing'}))
except Refused as refused:
    print(json.dumps({'ok': False, 'why': str(refused)}))
except Exception:
    print(json.dumps({'ok': False, 'why': 'unreadable'}))
`;

/** Why a picture was only named: a closed list, so it can be a metric's label. */
const refusals = [
  "missing",
  "unreadable",
  "too_many_pixels",
  "too_large",
  "unverified",
] as const;
type Refusal = (typeof refusals)[number];

const sizedSchema = z.union([
  z.object({
    ok: z.literal(true),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    shownWidth: z.number().int().positive(),
    shownHeight: z.number().int().positive(),
    png: z.boolean(),
  }),
  z.object({ ok: z.literal(false), why: z.enum(refusals) }),
]);

type Sized =
  | {
      readonly done: true;
      readonly width: number;
      readonly height: number;
      readonly shownWidth: number;
      readonly shownHeight: number;
      readonly target: string;
    }
  | { readonly done: false; readonly why: Refusal };

/** Where a picture's sized copy goes: named by its path, so a second look reuses the name. */
function targetBase(path: string) {
  return `${readbackFolder}/${createHash("sha256").update(path).digest("hex").slice(0, 16)}`;
}

/** The start of a file, at most `headBytes`, for its header: the rest is never read here. */
async function headOf(sandbox: Sandbox, path: string, signal: AbortSignal) {
  const stream = await sandbox.readFile({ path, signal });
  if (stream === null) return null;
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read in order, and stopped early. */
    while (size < readbackLimits.headBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.byteLength;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new Uint8Array(Buffer.concat(parts)).subarray(
    0,
    readbackLimits.headBytes
  );
}

/** A file's bytes, or null when there are more of them than `limit`: a copy is never read past it. */
async function boundedBytes(
  sandbox: Sandbox,
  path: string,
  limit: number,
  signal: AbortSignal
) {
  const stream = await sandbox.readFile({ path, signal });
  if (stream === null) return null;
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read in order, and stopped early. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      parts.push(value);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Our own check of a sized copy, whoever made it: a PNG or a JPEG by its bytes, inside the box and
 * the budget by its own header and size, and the size it was said to be. Anything else is refused.
 */
async function verified(
  context: ToolContext,
  target: string,
  shown: { readonly width: number; readonly height: number }
) {
  const sandbox = await context.getSandbox();
  const bytes = await boundedBytes(
    sandbox,
    target,
    readbackLimits.budgetBytes,
    context.abortSignal
  ).catch(() => null);
  if (bytes === null) return false;
  const sniffed = sniffMedia(bytes);
  if (
    sniffed.family !== "image" ||
    (sniffed.format !== "png" && sniffed.format !== "jpeg")
  ) {
    return false;
  }
  const header = declaredImageSize(bytes, sniffed.format);
  return (
    header !== undefined &&
    header.width === shown.width &&
    header.height === shown.height &&
    header.width <= readbackLimits.boxPx &&
    header.height <= readbackLimits.boxPx
  );
}

/** Sized inside the machine, by Pillow under the machine's own boundary. */
async function sizeInMachine(
  context: ToolContext,
  path: string
): Promise<Sized> {
  const sandbox = await context.getSandbox();
  const base = sandbox.resolvePath(targetBase(path));
  const run = await sandbox.run({
    command: [
      `mkdir -p ${shellQuoted(sandbox.resolvePath(readbackFolder))} &&`,
      `timeout ${String(readbackLimits.resizeMs / 1000)}`,
      `python3 -I -c ${shellQuoted(ladderScript)}`,
      shellQuoted(path),
      shellQuoted(base),
      String(readbackLimits.boxPx),
      String(readbackLimits.wireBytes),
      String(readbackLimits.budgetBytes),
      String(readbackLimits.maxPixels),
    ].join(" "),
    signal: context.abortSignal,
  });
  if (run.exitCode === 127) return { done: false, why: "missing" };
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: z.infer<typeof sizedSchema> | undefined;
  try {
    parsed = sizedSchema.safeParse(JSON.parse(line)).data;
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined) return { done: false, why: "unreadable" };
  if (!parsed.ok) return { done: false, why: parsed.why };
  const target = `${base}${parsed.png ? ".png" : ".jpg"}`;
  const shown = { width: parsed.shownWidth, height: parsed.shownHeight };
  if (!(await verified(context, target, shown))) {
    return { done: false, why: "unverified" };
  }
  return {
    done: true,
    width: parsed.width,
    height: parsed.height,
    shownWidth: shown.width,
    shownHeight: shown.height,
    target,
  };
}

/**
 * Sized by our media port, for a machine with no Pillow: the header is read first and a picture
 * past the pixel cap is never decoded, the port's own decoder has the same cap again, and its copy
 * is checked by the same rule as the machine's.
 */
async function sizeThroughPort(
  context: ToolContext,
  path: string
): Promise<Sized> {
  const sandbox = await context.getSandbox();
  const bytes = await sandbox.readBinaryFile({
    path,
    signal: context.abortSignal,
  });
  if (bytes === null) return { done: false, why: "unreadable" };
  const sniffed = sniffMedia(bytes);
  if (sniffed.family !== "image") return { done: false, why: "unreadable" };
  const declared = declaredImageSize(bytes, sniffed.format);
  if (declared === undefined) return { done: false, why: "unreadable" };
  if (declared.width * declared.height > readbackLimits.maxPixels) {
    return { done: false, why: "too_many_pixels" };
  }
  const { stack, ctl } = await turnStack(context);
  let image;
  try {
    image = await stack.media.normalizeImage(
      {
        bytes,
        format: sniffed.format,
        limits: {
          maxPixels: readbackLimits.maxPixels,
          maxBytes: readbackLimits.budgetBytes,
          maxSidePx: readbackLimits.boxPx,
          maxMs: readbackLimits.resizeMs,
        },
      },
      ctl(context.abortSignal)
    );
  } catch {
    return { done: false, why: "unreadable" };
  }
  const target = sandbox.resolvePath(
    `${targetBase(path)}${image.mediaType === "image/png" ? ".png" : ".jpg"}`
  );
  await sandbox.writeBinaryFile({ path: target, content: image.bytes });
  const shown = { width: image.width, height: image.height };
  if (!(await verified(context, target, shown))) {
    return { done: false, why: "unverified" };
  }
  return {
    done: true,
    width: declared.width,
    height: declared.height,
    shownWidth: shown.width,
    shownHeight: shown.height,
    target,
  };
}

function marketOf(auth: SessionContext["session"]["auth"]) {
  return taskWorkerIdentity(auth)?.market ?? turnAttributes(auth)?.market;
}

/** What the model reads in place of a picture that could not be sized: a line, never its bytes. */
function labelFor(path: string, why: Refusal): ReadFileToolOutput {
  const reason =
    why === "too_many_pixels"
      ? "it has more pixels than any photo, so it was not opened"
      : why === "too_large"
        ? "no copy of it small enough to show could be made"
        : "it is damaged, or is not a picture this machine can read";
  return {
    content: `Image ${path} could not be shown to you: ${reason}. You have not seen it. Check it with code (its size, its format) before saying anything about what it shows.`,
    path,
    totalLines: 0,
    truncated: false,
  };
}

/** The original's size and how to scale a position read off the copy back onto it. */
function coordinateNote(path: string, sized: Extract<Sized, { done: true }>) {
  const scale = sized.width / sized.shownWidth;
  return `This is a smaller copy for you to look at: ${path} itself is ${String(sized.width)} × ${String(sized.height)} px and is unchanged. You see it upright at ${String(sized.shownWidth)} × ${String(sized.shownHeight)}; multiply a position you read off this copy by ${scale.toFixed(2)} to find it in the file.`;
}

/** A picture over what the model is shown, or one eve could not show at all. */
async function sizedPicture(
  input: ReadFileToolInput,
  path: string,
  context: ToolContext
): Promise<ReadFileToolOutput> {
  const market = marketOf(context.session.auth);
  const refuse = (why: Refusal) => {
    noteComputeFile({ market, kind: "readback", outcome: "label", type: why });
    return labelFor(path, why);
  };
  // The header first, in our process and with nothing decoded: a bomb never reaches any decoder.
  const sandbox = await context.getSandbox();
  const head = await headOf(sandbox, path, context.abortSignal).catch(
    () => null
  );
  if (head === null) return refuse("unreadable");
  const sniffed = sniffMedia(head);
  if (sniffed.family !== "image") return refuse("unreadable");
  const declared = declaredImageSize(head, sniffed.format);
  if (
    declared !== undefined &&
    declared.width * declared.height > readbackLimits.maxPixels
  ) {
    return refuse("too_many_pixels");
  }
  let sized = await sizeInMachine(context, path).catch((): Sized => ({
    done: false,
    why: "missing",
  }));
  if (!sized.done && sized.why === "missing") {
    sized = await sizeThroughPort(context, path);
  }
  if (!sized.done) return refuse(sized.why);
  const shown = await oneResult(
    readFile.execute(
      {
        ...input,
        filePath: sized.target,
        offset: undefined,
        limit: undefined,
      },
      context
    )
  ).catch(() => undefined);
  if (shown?.file === undefined) return refuse("unverified");
  noteComputeFile({ market, kind: "readback", outcome: "resized" });
  return {
    ...shown,
    content: `${shown.content} ${coordinateNote(path, sized)}`,
  };
}

/** Whether eve refused to show a file because it was a picture past its limits, or not one it reads. */
function wasPictureRefusal(cause: unknown) {
  return (
    cause instanceof Error &&
    (/^Image ".*" is .*read_file shows images up to/su.test(cause.message) ||
      /appears to be a binary file/u.test(cause.message))
  );
}

/** Whether a picture eve would show is still more than one read may cost, or not a wire type. */
function pastOurLimits(file: NonNullable<ReadFileToolOutput["file"]>) {
  return (
    !wireTypes.has(file.mediaType) ||
    file.size > readbackLimits.budgetBytes ||
    (file.width ?? 0) > readbackLimits.boxPx ||
    (file.height ?? 0) > readbackLimits.boxPx
  );
}

async function isPicture(context: ToolContext, path: string) {
  const sandbox = await context.getSandbox();
  const head = await headOf(sandbox, path, context.abortSignal).catch(
    () => null
  );
  return head !== null && sniffMedia(head).family === "image";
}

/**
 * The code agent's `read_file` (its file mounts this, HX-B): eve's own, with card numbers taken out
 * of text (S-INJ-2), and every picture sized before the model sees it.
 */
export const sizedReadFile = defineTool<ReadFileToolInput, ReadFileToolOutput>({
  ...readFile,
  async execute(input, context) {
    let read: ReadFileToolOutput;
    try {
      read = await oneResult(readFile.execute(input, context));
    } catch (cause) {
      if (!wasPictureRefusal(cause)) throw cause;
      const sandbox = await context.getSandbox();
      const path = sandbox.resolvePath(input.filePath);
      if (!(await isPicture(context, path))) throw cause;
      return sizedPicture(input, path, context);
    }
    if (read.file === undefined) {
      return { ...read, content: scanForCards(read.content).scrubbed };
    }
    if (
      !read.file.mediaType.startsWith("image/") ||
      !pastOurLimits(read.file)
    ) {
      noteComputeFile({
        market: marketOf(context.session.auth),
        kind: "readback",
        outcome: "shown",
      });
      return read;
    }
    return sizedPicture(input, read.path, context);
  },
});
