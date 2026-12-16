/**
 * The one link preview a job's answer may show, as the founders ruled it on 2026-11-24 (one, for the
 * main topic, none where it adds nothing; decision DDD7): `previewOfJob`'s addresses, and for a
 * research answer only its main topic's own page, and only where that page's own picture, read on
 * our server, is content by its own size and pixels. Never by a site's name.
 */
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";
import { previewPictureAdds } from "@core/turn/link-preview";
import type { TaskRow } from "@db/services/tasks";
import { previewPictureOf } from "../pages/build";
import { previewOfJob } from "./results";

function ctlFor(root: TaskRow, ms: number): Ctl {
  return {
    market: root.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId },
  };
}

/**
 * The preview a job's answer may show (DDD7): `previewOfJob`'s, and for research only its main
 * topic's own page, and only where that page's own picture adds something as its size and pixels
 * read (`previewPictureAdds`); else none. The founder's deep dive went with one very large logo.
 */
export async function answerPreviewOfJob(
  root: TaskRow,
  workers: readonly TaskRow[]
) {
  const { listed, main } = await previewOfJob(workers);
  if (root.kind !== "research") return { listed, main };
  // With no page read under its first fact, the main topic is the first listed address its first
  // facts write, exactly as listed, as the words would show it.
  const page =
    main ??
    workers
      .flatMap((worker) => worker.judged?.kept ?? [])
      .flatMap(({ text }) =>
        Array.from(text.matchAll(/https?:\/\/[^\s<>"“”)]+/gu))
      )
      .map(([address]) => address.replace(/[.,;:!?\]]+$/u, ""))
      .find((address) => listed.includes(address));
  if (page === undefined) return undefined;
  const picture = await previewPictureOf(
    productionComposition.stackFor(root.market),
    ctlFor(root, previewReadMs),
    page,
    {
      // Only the one address this job's own search listed or a worker read, exactly as listed.
      mayRead: (url) => Promise.resolve(url === page && listed.includes(url)),
      mayFollow: (from, to) => sameHost(from, to),
    }
  );
  return previewPictureAdds(picture)
    ? { listed: [page], main: page }
    : undefined;
}

/** How long a research preview's picture may take to read and measure before none goes (DDD7). */
const previewReadMs = 6000;

function sameHost(from: string, to: string) {
  try {
    return new URL(from).hostname === new URL(to).hostname;
  } catch {
    return false;
  }
}
