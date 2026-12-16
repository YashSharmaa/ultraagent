/**
 * Our A2A server (agent protocols, P4; decisions AGP1, AGP5, AGB-p4-p5-1 to AGB-p4-p5-3): another
 * agent reaches one of our people only at the address they turned on and gave it,
 * `/a2a/v1/u/<handle>`, the HTTP+JSON binding's base for them. `POST .../message:send` sends them
 * a request, which becomes one message in their own chat and does nothing by itself;
 * `GET .../tasks/<id>` reads how it stands; `POST .../tasks/<id>:cancel` takes it back. Anything
 * else under `/a2a/` is not found: there is no directory and no way to list or guess a person.
 *
 * Before any body is read: a handle that is on, whose person is through the door in a market whose
 * gate allows `a2aInbound` (else 404, the same as a handle that never was), a version we speak, and
 * a bearer JWT the calling agent signed with a key in its own origin's key set, for this address,
 * used once (else 401 with the challenge). Then its rates (429). Nothing here logs a token, a
 * handle or anything a caller sent.
 */
import { defineChannel, GET, POST } from "eve/channels";
import { z } from "zod";
import { extractBearerToken } from "eve/channels/auth";
import { productionComposition } from "@compose/production";
import { agentProtocols } from "@config/settings";
import {
  errorBody,
  peerChallenge,
  personAddressOf,
  personCallOf,
  readSendMessage,
  sendAnswer,
  taskView,
  versionOfHeader,
} from "@core/agent-protocols/a2a";
import type { A2aError, A2aVersion } from "@core/agent-protocols/a2a";
import { a2aErrors } from "@core/agent-protocols/a2a";
import type { JsonObject } from "@core/control-plane/types";
import { featureOnIn } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { cancelPeerTask, peerTaskOf } from "@db/services/agent-peers";
import { publicOrigin } from "@shared/environment/origin";
import {
  callerOf,
  handleOwnerOf,
  inboundFeature,
  takeRequest,
  withinRates,
} from "@agent/lib/a2a/inbound";

const { a2a } = agentProtocols;

const noStore = { "cache-control": "no-store" };

const failed = (
  error: A2aError,
  message: string,
  headers: Record<string, string> = {}
) =>
  Response.json(errorBody(error, message), {
    status: a2aErrors[error].status,
    headers: { ...noStore, ...headers },
  });

function answer(body: JsonObject, version: A2aVersion) {
  const headers =
    version === "1.0" ? { ...noStore, "a2a-version": "1.0" } : noStore;
  return Response.json(body, { headers });
}

const noOne = () =>
  failed(
    "not_found",
    "Nobody is at this address. Reach one of our people at the address they gave you."
  );

async function servingOrigin() {
  try {
    const { plane } = await productionComposition.source.effective();
    const on = Object.keys(plane.markets).some((market) =>
      featureOnIn(plane, market, inboundFeature)
    );
    return on ? publicOrigin() : undefined;
  } catch (cause) {
    console.error(`[a2a] could not read the plane: ${errorTagOf(cause)}`);
    return undefined;
  }
}

async function bodyOf(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return "type";
  const text = await request.text().catch(() => "");
  if (new TextEncoder().encode(text).byteLength > a2a.bodyBytes) return "size";
  try {
    const json = z.json().safeParse(JSON.parse(text));
    return json.success ? { json: json.data } : "parse";
  } catch {
    return "parse";
  }
}

async function handle(
  request: Request,
  params: Readonly<Record<string, string | undefined>>
) {
  const origin = await servingOrigin();
  if (origin === undefined)
    return new Response(null, { status: 404, headers: noStore });
  const call = personCallOf(request.method, params.first ?? "", params.second);
  if (call === undefined) return noOne();
  const version = versionOfHeader(request.headers.get("a2a-version"));
  if (version === undefined) {
    return failed("version", "This server speaks A2A 1.0 and 0.3.");
  }
  const owner = await handleOwnerOf(params.handle ?? "", new Date());
  if (!owner) return noOne();
  const realm = personAddressOf(origin, owner.handle);
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === null) {
    return failed(
      "unauthenticated",
      "Sign the call with your own agent's key.",
      {
        "www-authenticate": peerChallenge(realm, false),
      }
    );
  }
  const caller = await callerOf(owner, origin, token);
  // A blocked agent is told what anyone at an address that is off is told.
  if (caller.outcome === "blocked") return noOne();
  if (caller.outcome === "refused") {
    return failed("unauthenticated", "The token does not prove your origin.", {
      "www-authenticate": peerChallenge(realm, true),
    });
  }
  if (!(await withinRates(owner, caller.origin))) {
    return failed("rate", "Too many requests. Try again later.", {
      "retry-after": "3600",
    });
  }
  const now = new Date();
  if (call.kind !== "send") {
    const where = {
      taskId: call.taskId,
      handle: owner.handle,
      peerOrigin: caller.origin,
      now,
    };
    if (call.kind === "get") {
      const task = await peerTaskOf(db, where);
      return task
        ? answer(taskView(task, version), version)
        : failed("not_found", "No such task of yours.");
    }
    const cancelled = await cancelPeerTask(db, where);
    if (cancelled === undefined)
      return failed("not_found", "No such task of yours.");
    if (cancelled === "not_cancelable") {
      return failed(
        "not_cancelable",
        "The person has already answered this task."
      );
    }
    return answer(taskView(cancelled, version), version);
  }
  const body = await bodyOf(request);
  if (body === "type") return failed("content_type", "Send application/json.");
  if (body === "size") return failed("too_long", "The request is too large.");
  if (body === "parse") return failed("invalid", "The body is not JSON.");
  const read = readSendMessage(body.json, a2a.requestChars);
  if (!read.ok) return failed(read.code, read.message);
  const taken = await takeRequest(owner, caller.origin, read.request);
  if (taken.outcome === "injected") {
    return failed(
      "invalid",
      "This request was not taken: parts of it read as instructions aimed at an assistant."
    );
  }
  if (taken.outcome !== "task") {
    return failed(
      "unavailable",
      "This request could not be checked just now. Try again shortly.",
      {
        "retry-after": "60",
      }
    );
  }
  return answer(sendAnswer(taken.task, version), version);
}

function guarded(
  request: Request,
  params: Readonly<Record<string, string | undefined>>
) {
  return handle(request, params).catch((cause: unknown) => {
    console.error(`[a2a] request failed: ${errorTagOf(cause)}`);
    return new Response(null, { status: 500, headers: noStore });
  });
}

const prefix = "/a2a/v1/u/:handle";

export default defineChannel({
  routes: [
    POST(`${prefix}/:first`, (request, { params }) => guarded(request, params)),
    GET(`${prefix}/:first/:second`, (request, { params }) =>
      guarded(request, params)
    ),
    POST(`${prefix}/:first/:second`, (request, { params }) =>
      guarded(request, params)
    ),
    // The card's own endpoint, with no person in it: nobody is there.
    POST("/a2a/v1/:first", () => Promise.resolve(noOne())),
  ],
});
