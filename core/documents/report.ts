/**
 * The detail behind background work, as a file: what stood after the judge, what could not be
 * confirmed, and where each fact came from. Only what the judge kept or hedged goes in, in the
 * worker's words, and only addresses the system itself recorded, so nothing here was invented on
 * the way.
 */
import { sourceAddressOf } from "../cards/caption";
import { heldBackNotice } from "../content-screen/screen";
import type { DocumentBlock, DocumentSpec } from "../ports/document";
import { gapsToSay } from "../orchestration/fan-in";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
import {
  heardWordsOfBody,
  ownWordsOfBody,
  withoutCommands,
} from "../turn/inbound-body";

/** The most of their words a file's "What was asked" holds, cut at a word. */
const askedChars = 600;
/** Fewer words than this are an answer to a question of ours, not the ask itself. */
const askedLeastWords = 4;

/** A message's own typed and heard words on one line, every chat command line taken out. */
export function wordsOfMessage(body: string) {
  return [ownWordsOfBody(body), heardWordsOfBody(body)]
    .map((part) => withoutCommands(part).replaceAll(/\s+/gu, " ").trim())
    .filter((part) => part !== "")
    .join(" ");
}

/**
 * "What was asked" in a file or on a page a job makes, from the job's record of its own messages
 * (SXS2-P1-4): one message of theirs gives its words, as they typed or said them, with no chat
 * command; more than one, or none, gives the job's own few words (its label), so a line anyone
 * they forward a file to reads never runs two of their messages together, nor holds one the job
 * does not answer (fails closed). Never the wider window a job's judge reads: that keeps whatever
 * they said in the half hour before, and on the acceptance run of 2026-11-26 the research PDF opened
 * with their diet, their sister's birthday and two reminders (06), and an email job's Google Doc
 * with earlier asks and two link codes (16); a job started under a later message printed that one
 * (42's "what's 17% of 2,340?", 43's "cancel the Tokyo one").
 */
export function askedForFile(bodies: readonly string[], label: string) {
  // A message that is only a chat command is no part of what they asked (SXS1-2).
  const messages = bodies.map(wordsOfMessage).filter((words) => words !== "");
  if (messages.length !== 1) return label;
  const words = messages[0] ?? "";
  // A bare "yes" or "norway" that answered a question of ours says nothing on its own: the label.
  if (words.split(" ").length < askedLeastWords) return label;
  if (words.length <= askedChars) return words;
  const cut = words.slice(0, askedChars);
  const space = cut.lastIndexOf(" ");
  return `${(space > askedChars / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Past this many findings, or this many words, a result is worth a file beside its message. */
const findingsForAFile = 3;
const wordsForAFile = 120;

export function wantsAResultFile(
  claims: readonly WorkerClaim[],
  /** Parts that ran side by side, such as one per thing compared. */
  parts = 1,
  /**
   * The most words the message itself holds (FRS1, the founders' shape): findings past it go on a
   * page, so nothing they asked for is left out of both the message and the page.
   */
  messageWords = wordsForAFile
) {
  if (parts > 1 && claims.length >= 2) return true;
  const words = claims.reduce(
    (sum, claim) => sum + claim.text.split(/\s+/u).filter(Boolean).length,
    0
  );
  return (
    claims.length >= findingsForAFile ||
    words >= Math.min(wordsForAFile, messageWords)
  );
}

export interface ReportSource {
  readonly url: string;
  readonly title?: string | undefined;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

/**
 * The sources these claims cite, each once, in the order they were read, as every form lists them:
 * the made page, the document and its PDF (decision PCM19). Each at the address `sourceAddressOf`
 * shows, its site's front page, titled by its host, for one whose own address must not be shown
 * (PCM7): the document listed a booking session's address whole that the page hid. Titled by the
 * page's first line; a page the screen held opens on the hold's notice, which is never its title
 * (C3: the acceptance run's first source read "[Held back: ...] axis.bank.in", 42), so it is titled
 * by the name its markup gives (`namesByUrl`), or else its host.
 */
export function sourcesOf(
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[],
  namesByUrl: ReadonlyMap<string, string> = new Map()
): ReportSource[] {
  const cited = new Set(claims.flatMap((claim) => claim.evidence));
  const out: ReportSource[] = [];
  for (const item of evidence) {
    if (!cited.has(item.id) || item.url === undefined) continue;
    const shown = sourceAddressOf(item.url);
    if (shown === undefined || out.some(({ url }) => url === shown.url)) {
      continue;
    }
    if (shown.front) {
      out.push({ url: shown.url, title: hostOf(shown.url) });
      continue;
    }
    const firstLine = item.text.split("\n", 1)[0]?.trim();
    if (firstLine?.includes(heldBackNotice) === true) {
      out.push({
        url: shown.url,
        title: (namesByUrl.get(item.url) ?? hostOf(item.url)).slice(0, 120),
      });
      continue;
    }
    out.push({
      url: shown.url,
      title:
        firstLine !== undefined && firstLine !== "" && firstLine.length <= 120
          ? firstLine
          : undefined,
    });
  }
  return out;
}

/** A claim's sources as their numbers in that list, " [1][3]", or nothing. */
export function numberedSources(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  sources: readonly ReportSource[]
) {
  const urls = new Set(
    evidence.flatMap((item) =>
      claim.evidence.includes(item.id) && item.url !== undefined
        ? (sourceAddressOf(item.url)?.url ?? [])
        : []
    )
  );
  const numbers = sources.flatMap((source, index) =>
    urls.has(source.url) ? [`[${String(index + 1)}]`] : []
  );
  return numbers.length > 0 ? ` ${numbers.join("")}` : "";
}

export function researchReport(input: {
  readonly title: string;
  /**
   * What was asked, as `askedForFile` gives it: never the judge's wider window. Empty leaves the
   * line out, as the other-turn guard does when it would carry another message of theirs.
   */
  readonly request: string;
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly couldNotCheck: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  readonly checkedAt: number;
  /** The judge could not be asked, so nothing here was checked against its sources. */
  readonly unchecked: boolean;
  /** The pick, the doubt under it, each part's answer and the table, as the message leads (RPK6). */
  readonly lead?: readonly string[] | undefined;
  /** What nothing read could confirm is said in, the page's copy keys (JN5). */
  readonly unconfirmed: UnconfirmedWords;
}) {
  const sources = sourcesOf([...input.kept, ...input.hedged], input.evidence);
  const day = new Date(input.checkedAt).toISOString().slice(0, 10);
  const lead = input.lead ?? [];
  const blocks: DocumentBlock[] = [
    ...(input.request === ""
      ? []
      : [{ type: "note" as const, text: `What was asked: ${input.request}` }]),
    ...(lead.length > 0
      ? [{ type: "bullets" as const, items: [...lead] }]
      : []),
    { type: "heading", text: "What I found", level: 2 },
    {
      type: "bullets",
      items: input.kept.map(
        (claim) =>
          `${claim.text}${numberedSources(claim, input.evidence, sources)}`
      ),
    },
  ];
  blocks.push(
    ...unconfirmedBlocks(
      input.hedged.map(
        (claim) =>
          `${claim.text}${numberedSources(claim, input.evidence, sources)}`
      ),
      input.couldNotCheck,
      input.unconfirmed
    )
  );
  if (sources.length > 0) {
    blocks.push(
      { type: "heading", text: "Sources", level: 2 },
      {
        type: "bullets",
        items: sources.map(
          (source, index) =>
            `[${String(index + 1)}] ${source.title ? `${source.title}: ` : ""}${source.url}`
        ),
      }
    );
  }
  blocks.push({
    type: "note",
    text: input.unchecked
      ? `Found on ${day}. This could not be checked against its sources, so treat it as unverified.`
      : `Checked on ${day} against the sources listed, as they read that day. Sources change.`,
  });
  const spec: DocumentSpec = { format: "pdf", title: input.title, blocks };
  return { spec, sources };
}

/**
 * The words a made file says what nothing read could confirm in (DDD3, JN5): the plane's own copy,
 * `hostedPages.researchDoubted` and `researchGap` (`{{gap}}`), the very keys the page reads, so the
 * page, the PDF and the document say one market's words.
 */
export interface UnconfirmedWords {
  readonly doubted: string;
  readonly gap: string;
}

/**
 * What nothing read could confirm, and what could not be found out, as a made file says them
 * (decision DDD3, the founders' ruling of 2026-11-20: no "couldn't confirm" lists): the doubted
 * findings under what was found, after their one marker, and the first gap that bears on their ask
 * as one line. Never a heading of their own. Worded from the page's copy keys (JN5).
 */
export function unconfirmedBlocks(
  doubted: readonly string[],
  gaps: readonly string[],
  words: UnconfirmedWords
): DocumentBlock[] {
  // The gap the message says, never our own check's line ahead of it (CNX1).
  const [gap] = gapsToSay(gaps);
  return [
    ...(doubted.length === 0
      ? []
      : [
          {
            type: "note" as const,
            text: words.doubted,
          },
          { type: "bullets" as const, items: [...doubted] },
        ]),
    ...(gap === undefined
      ? []
      : [
          {
            type: "note" as const,
            text: words.gap.replaceAll("{{gap}}", gap.replace(/[.!?]+$/u, "")),
          },
        ]),
  ];
}
