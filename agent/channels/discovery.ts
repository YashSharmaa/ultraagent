import { createHash } from "node:crypto";
import { defineChannel, GET } from "eve/channels";
import controlPlane from "@config/control-plane";
import { agentProtocols } from "@config/settings";
import { agentIdentity, productionComposition } from "@compose/production";
import {
  agentCard,
  cardSignatureHeader,
  cardSigningInput,
  clientMetadataDocument,
  discoveryPaths,
  keySet,
  protectedResourceMetadata,
  signedAgentCard,
} from "@core/agent-protocols/discovery";
import {
  contentDigestOf,
  directoryMediaType,
  keyDirectory,
  signedDirectoryHeaders,
  webBotAuthPaths,
} from "@core/ports/web-bot-auth";
import type { JsonObject } from "@core/control-plane/types";
import { featureOnIn } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { publicOrigin } from "@shared/environment/origin";

/**
 * Discovery for other agents and MCP clients (agent protocols, P2; decisions AGP1, AGP2): our
 * signed A2A agent card, the key set its signature names, our MCP server's protected-resource
 * metadata and our MCP client's metadata document. Public and about nobody: each says our product
 * and its skills, never a vendor, and takes nothing in. Served only while `agentDiscovery` is on in
 * some market (a kill in every market takes all four down), only from a deployment with a public
 * address, and the card and key set only where this process holds its signing key. Since P7 it
 * also serves Web Bot Auth's key directory, the same key, while `webBotAuth` is on in some market.
 */
const notFound = () =>
  new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

function documentResponse(document: JsonObject) {
  return Response.json(document, {
    headers: {
      "cache-control": `public, max-age=${String(agentProtocols.discoveryCacheSeconds)}`,
      "access-control-allow-origin": "*",
    },
  });
}

/** The origin to name, where discovery is on; nothing where it is off or cannot be read. */
async function servingOrigin() {
  try {
    const { plane } = await productionComposition.source.effective();
    const on = Object.keys(plane.markets).some((market) =>
      featureOnIn(plane, market, "agentDiscovery")
    );
    return on ? publicOrigin() : undefined;
  } catch (cause) {
    console.error(`[discovery] could not read the plane: ${errorTagOf(cause)}`);
    return undefined;
  }
}

function serve(build: (origin: string) => JsonObject | undefined) {
  return async () => {
    const origin = await servingOrigin();
    const document = origin === undefined ? undefined : build(origin);
    return document === undefined ? notFound() : documentResponse(document);
  };
}

const product = controlPlane.product.name;

export default defineChannel({
  routes: [
    GET(
      discoveryPaths.agentCard,
      serve((origin) => {
        const identity = agentIdentity();
        if (identity === undefined) return undefined;
        const card = agentCard({
          product,
          origin,
          version: agentProtocols.cardVersion,
        });
        const header = cardSignatureHeader({
          origin,
          kid: identity.publicJwk.kid,
        });
        const { protectedPart, bytes } = cardSigningInput(card, header);
        return signedAgentCard(card, protectedPart, identity.sign(bytes));
      })
    ),
    GET(
      discoveryPaths.jwks,
      serve(() => {
        const identity = agentIdentity();
        return identity === undefined ? undefined : keySet(identity.publicJwk);
      })
    ),
    GET(
      discoveryPaths.protectedResource,
      serve((origin) => protectedResourceMetadata({ product, origin }))
    ),
    GET(
      discoveryPaths.clientMetadata,
      serve((origin) => clientMetadataDocument({ product, origin }))
    ),
    GET(webBotAuthPaths.directory, () => keyDirectoryResponse()),
  ],
});

/**
 * Web Bot Auth's key directory (P7; AGP12, AGB-p6-p7-6): the key our browser signs each request
 * with, as a JWKS in the draft's own media type, the response itself signed over our authority and
 * its `Content-Digest`, so a site can check we hold the key it lists. Served while `webBotAuth` is
 * on in some market and this process holds the key.
 */
async function keyDirectoryResponse() {
  try {
    const { plane } = await productionComposition.source.effective();
    const on = Object.keys(plane.markets).some((market) =>
      featureOnIn(plane, market, "webBotAuth")
    );
    const origin = on ? publicOrigin() : undefined;
    const identity = agentIdentity();
    if (origin === undefined || identity === undefined) return notFound();
    const body = JSON.stringify(keyDirectory(identity.publicJwk));
    const created = Math.floor(Date.now() / 1000);
    const signed = signedDirectoryHeaders({
      authority: new URL(origin).host,
      contentDigest: contentDigestOf(
        new Uint8Array(createHash("sha256").update(body).digest())
      ),
      keyid: identity.publicJwk.kid,
      created,
      expires: created + agentProtocols.webBotAuth.directoryCacheSeconds,
      sign: (bytes) => identity.sign(bytes),
    });
    return new Response(body, {
      headers: {
        ...signed,
        "content-type": directoryMediaType,
        "cache-control": `max-age=${String(agentProtocols.webBotAuth.directoryCacheSeconds)}`,
        "access-control-allow-origin": "*",
      },
    });
  } catch (cause) {
    console.error(
      `[discovery] could not serve the key directory: ${errorTagOf(cause)}`
    );
    return notFound();
  }
}
