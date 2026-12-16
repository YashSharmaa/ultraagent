/**
 * A made-up ElevenLabs account for the clearing job's tests (DVC1 to DVC3): it keeps what it is
 * asked to make, as the real one does, in a history, a set of transcripts and a set of isolations,
 * answers deletes and reads by id in the formats read from the real account on 2026-11-17, and
 * writes down every call. It starts holding items of its owner's own, which nothing of ours may
 * list, read or delete.
 *
 * An isolation answers its id in `audio-isolation-id`, and its delete answers 204 once and then 404
 * (the sound round's probe c; round 3d's fake had no isolation path, which is how a wrong header
 * went unseen). A voice read by its id answers `category: "premade"`, so the voice adapter that
 * checks its voice is stock before it speaks (SNC) speaks here; the fake has no voice of anyone's.
 */
const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);

/** What the history answers for an id it does not have, as read on 2026-11-17. */
function notFoundInHistory(id: string) {
  return new Response(
    JSON.stringify({
      detail: {
        type: "invalid_request",
        code: "bad_request",
        message: `A history item with ID '${id}' was not found on the server.`,
      },
    }),
    { status: 400, headers: { "content-type": "application/json" } }
  );
}

interface AccountCall {
  readonly method: string;
  readonly path: string;
}

let counter = 0;
function newId(prefix: string) {
  counter += 1;
  return `${prefix}${String(counter).padStart(12, "0")}xYz`;
}

export function fakeElevenlabsAccount(input: {
  /** History items already there that are the owner's, not ours. */
  readonly owners: readonly string[];
  /** Answer every delete with this status instead, while it is set. */
  readonly failDeletes?: () => number | undefined;
}) {
  const history = new Set<string>(input.owners);
  const transcripts = new Set<string>();
  const songs = new Set<string>();
  const isolations = new Set<string>();
  let effects = 0;
  const calls: AccountCall[] = [];

  const fetch: typeof globalThis.fetch = async (target, init) => {
    const request = new Request(target, init);
    const url = new URL(request.url);
    const { method } = request;
    const path = url.pathname;
    calls.push({ method, path });
    await request.arrayBuffer();
    if (method === "POST" && path.startsWith("/v1/text-to-speech/")) {
      const id = newId("hist");
      history.add(id);
      return new Response(mp3, {
        headers: {
          "content-type": "audio/mpeg",
          "history-item-id": id,
          "request-id": newId("req"),
        },
      });
    }
    if (method === "POST" && path === "/v1/speech-to-text") {
      const id = newId("tr");
      transcripts.add(id);
      return new Response(
        JSON.stringify({
          text: "A made-up line.",
          language_code: "en",
          transcription_id: id,
          words: [],
        }),
        {
          headers: {
            "content-type": "application/json",
            "transcription-id": id,
          },
        }
      );
    }
    if (method === "POST" && path === "/v1/sound-generation") {
      effects += 1;
      return new Response(mp3, { headers: { "content-type": "audio/mpeg" } });
    }
    if (method === "POST" && path === "/v1/music") {
      const id = newId("song");
      songs.add(id);
      return new Response(mp3, {
        headers: { "content-type": "audio/mpeg", "song-id": id },
      });
    }
    if (method === "POST" && path === "/v1/audio-isolation") {
      const id = newId("iso");
      isolations.add(id);
      return new Response(mp3, {
        headers: { "content-type": "audio/mpeg", "audio-isolation-id": id },
      });
    }
    const isolation = /^\/v1\/audio-isolation\/history\/([\w-]+)$/u.exec(
      path
    )?.[1];
    if (isolation !== undefined && method === "DELETE") {
      const status = input.failDeletes?.();
      if (status !== undefined) return new Response("{}", { status });
      return isolations.delete(isolation)
        ? new Response(null, { status: 204 })
        : new Response(
            JSON.stringify({
              detail: { code: "audio_isolation_history_item_not_found" },
            }),
            { status: 404 }
          );
    }
    const voice = /^\/v1\/voices\/([\w-]+)$/u.exec(path)?.[1];
    if (voice !== undefined && method === "GET") {
      return new Response(
        JSON.stringify({ voice_id: voice, category: "premade" }),
        { headers: { "content-type": "application/json" } }
      );
    }
    const historyItem = /^\/v1\/history\/([\w-]+)$/u.exec(path)?.[1];
    if (historyItem !== undefined) {
      if (method === "DELETE") {
        const status = input.failDeletes?.();
        if (status !== undefined) return new Response("{}", { status });
        if (!history.delete(historyItem)) {
          return new Response(
            JSON.stringify({ detail: { code: "history_item_not_found" } }),
            { status: 404 }
          );
        }
        return new Response(JSON.stringify({ status: "ok" }));
      }
      return history.has(historyItem)
        ? new Response(JSON.stringify({ history_item_id: historyItem }))
        : notFoundInHistory(historyItem);
    }
    const transcript = /^\/v1\/speech-to-text\/transcripts\/([\w-]+)$/u.exec(
      path
    )?.[1];
    if (transcript !== undefined) {
      if (method === "DELETE") {
        const status = input.failDeletes?.();
        if (status !== undefined) return new Response("{}", { status });
        return new Response(null, {
          status: transcripts.delete(transcript) ? 200 : 404,
        });
      }
      return new Response(null, {
        status: transcripts.has(transcript) ? 200 : 404,
      });
    }
    return new Response(JSON.stringify({ detail: "not in this fake" }), {
      status: 500,
    });
  };

  return {
    fetch,
    calls,
    history,
    transcripts,
    songs,
    isolations,
    effects: () => effects,
    /**
     * Every call that lists anything, or names an id that is not one of ours. Reading one stock
     * voice by its id is the voice adapter's check before it speaks (SNC): not an item, and not a
     * list, so it is not counted; listing the voices is.
     */
    beyond(ours: ReadonlySet<string>) {
      return calls.filter(({ method, path }) => {
        if (method === "POST") return false;
        if (method === "GET" && /^\/v1\/voices\/[\w-]+$/u.test(path))
          return false;
        const id = path.split("/").at(-1) ?? "";
        return (
          path === "/v1/history" ||
          path === "/v1/voices" ||
          path === "/v1/speech-to-text/transcripts" ||
          path.endsWith("/history") ||
          !ours.has(id)
        );
      });
    },
  };
}
