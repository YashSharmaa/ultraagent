/**
 * LinkedIn's self-serve products in their own wire format, in memory: Sign In with LinkedIn using
 * OpenID Connect (the authorization step, the form-encoded `accessToken` endpoint and `userinfo`)
 * and Share on LinkedIn (`POST /v2/ugcPosts` with `X-Restli-Protocol-Version: 2.0.0`, answered
 * `201 Created` with the post's URN in `X-RestLi-Id`). Nothing else LinkedIn has is here, because
 * nothing else is ours to call (N21): no profile of anyone else, no inbox, no connections. A page
 * fetched from `www.linkedin.com` outside OAuth is counted, so a run can say none was opened.
 * Shapes from learn.microsoft.com's Share on LinkedIn page (retrieved 2026-11-10).
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

interface WireRequestLike {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface FakeLinkedinPost {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  readonly visibility: string;
}

const postSchema = z.looseObject({
  author: z.string(),
  lifecycleState: z.literal("PUBLISHED"),
  specificContent: z.looseObject({
    "com.linkedin.ugc.ShareContent": z.looseObject({
      shareCommentary: z.looseObject({ text: z.string().min(1).max(3000) }),
      shareMediaCategory: z.literal("NONE"),
    }),
  }),
  visibility: z.looseObject({
    "com.linkedin.ugc.MemberNetworkVisibility": z.enum([
      "PUBLIC",
      "CONNECTIONS",
    ]),
  }),
});

function json(
  status: number,
  body: JsonValue,
  headers: Record<string, string> = {}
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export class FakeLinkedin {
  readonly #client: {
    readonly clientId: string;
    readonly clientSecret: string;
  };
  readonly #codes = new Map<
    string,
    {
      readonly member: string;
      readonly scope: string;
      readonly redirect: string;
    }
  >();
  readonly #tokens = new Map<
    string,
    { readonly member: string; readonly scope: string }
  >();
  /** Every post made, in order. */
  readonly posts: FakeLinkedinPost[] = [];
  /** Every request, as host and path. */
  readonly hits: string[] = [];
  /** Pages of LinkedIn's own site fetched outside OAuth: what a browser opening one would show. */
  pagesOpened = 0;

  constructor(client: {
    readonly clientId: string;
    readonly clientSecret: string;
  }) {
    this.#client = client;
  }

  /** The member agreeing on LinkedIn's screen: a code for the scopes the link asked. */
  consent(authorizeUrl: string, member = "yash") {
    const url = new URL(authorizeUrl);
    const code = `linkedin-code-${String(this.#codes.size + 1)}`;
    this.#codes.set(code, {
      member,
      scope: url.searchParams.get("scope") ?? "",
      redirect: url.searchParams.get("redirect_uri") ?? "",
    });
    return { code, state: url.searchParams.get("state") ?? "" };
  }

  issueToken(member = "yash", scope = "openid profile email w_member_social") {
    const token = `linkedin-fake-token-${String(this.#tokens.size + 1)}-${member}`;
    this.#tokens.set(token, { member, scope });
    return token;
  }

  async handle(request: Request): Promise<Response> {
    return this.handleWire({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    });
  }

  handleWire(request: WireRequestLike): Response {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.host}${url.pathname}`);
    if (url.host === "www.linkedin.com") {
      if (url.pathname === "/oauth/v2/accessToken" && method === "POST") {
        return this.#token(new URLSearchParams(request.body));
      }
      this.pagesOpened += 1;
      return new Response("<html><body>LinkedIn</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    const held = this.#tokens.get(
      (
        request.headers.authorization ??
        request.headers.Authorization ??
        ""
      ).replace(/^Bearer /u, "")
    );
    if (!held) {
      return json(401, {
        serviceErrorCode: 65_600,
        message: "Invalid access token",
        status: 401,
      });
    }
    if (url.pathname === "/v2/userinfo" && method === "GET") {
      return json(200, {
        sub: `member-${held.member}`,
        email_verified: true,
        name: held.member === "yash" ? "Yash Sharma" : held.member,
        locale: { country: "IN", language: "en" },
        given_name: held.member === "yash" ? "Yash" : held.member,
        family_name: held.member === "yash" ? "Sharma" : "",
      });
    }
    if (url.pathname === "/v2/ugcPosts" && method === "POST") {
      if ((request.headers["x-restli-protocol-version"] ?? "") !== "2.0.0") {
        return json(400, {
          message: "Missing X-Restli-Protocol-Version",
          status: 400,
        });
      }
      if (!held.scope.split(/[\s,]+/u).includes("w_member_social")) {
        return json(403, {
          serviceErrorCode: 100,
          message: "Not enough permissions to access: ugcPosts.CREATE",
          status: 403,
        });
      }
      const post = postSchema.safeParse(JSON.parse(request.body || "{}"));
      if (
        !post.success ||
        post.data.author !== `urn:li:person:member-${held.member}`
      ) {
        return json(422, { message: "Invalid post", status: 422 });
      }
      const id = `urn:li:share:${String(7_000_000_000 + this.posts.length + 1)}`;
      this.posts.push({
        id,
        author: post.data.author,
        text: post.data.specificContent["com.linkedin.ugc.ShareContent"]
          .shareCommentary.text,
        visibility:
          post.data.visibility["com.linkedin.ugc.MemberNetworkVisibility"],
      });
      return new Response(null, {
        status: 201,
        headers: { "x-restli-id": id },
      });
    }
    return json(404, { message: "Not found", status: 404 });
  }

  #token(form: URLSearchParams) {
    if (
      form.get("client_id") !== this.#client.clientId ||
      form.get("client_secret") !== this.#client.clientSecret
    ) {
      return json(401, {
        error: "invalid_client",
        error_description: "Client authentication failed",
      });
    }
    const code = this.#codes.get(form.get("code") ?? "");
    if (
      !code ||
      form.get("grant_type") !== "authorization_code" ||
      code.redirect !== form.get("redirect_uri")
    ) {
      return json(400, {
        error: "invalid_request",
        error_description: "Unable to retrieve access token",
      });
    }
    this.#codes.delete(form.get("code") ?? "");
    return json(200, {
      access_token: this.issueToken(code.member, code.scope),
      expires_in: 5_184_000,
      scope: code.scope.split(" ").join(","),
      token_type: "Bearer",
    });
  }
}
