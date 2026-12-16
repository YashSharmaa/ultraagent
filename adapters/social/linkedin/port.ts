/**
 * Share on LinkedIn and Sign In with LinkedIn's `userinfo`, read from learn.microsoft.com's Share on
 * LinkedIn page (retrieved 2026-11-10): who the member is (`GET /v2/userinfo`, whose `sub` is the
 * id in their person URN), and a text post in their name (`POST /v2/ugcPosts` with
 * `X-Restli-Protocol-Version: 2.0.0`, answered `201 Created` with the post's URN in
 * `X-RestLi-Id`). Nothing else: no one else's profile, no feed, no inbox, no connections (N21).
 * A post is never sent twice: any answer but a 201 is handed back as it is, and nothing retries it.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { SocialPort } from "@core/ports/social";

const apiRoot = "https://api.linkedin.com/v2";
const callLimitMs = 10_000;

const userinfoSchema = z.looseObject({
  sub: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
});

function errorOf(status: number) {
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The member has not allowed this."
    );
  }
  return new PortError(
    "connector.status",
    `LinkedIn answered ${String(status)}.`,
    {
      retryable: false,
    }
  );
}

const signalFor = (ctl: Ctl) =>
  AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]);

export function createLinkedinSocialPort(deps: AdapterDeps): SocialPort {
  const whoAmI = async (access: ConnectorAccess, ctl: Ctl) => {
    const response = await deps
      .fetch(`${apiRoot}/userinfo`, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${access.accessToken}`,
        },
        signal: signalFor(ctl),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "LinkedIn did not answer.",
          {
            cause,
            retryable: true,
          }
        );
      });
    if (!response.ok) {
      await response.body?.cancel();
      throw errorOf(response.status);
    }
    const said = userinfoSchema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!said.success) {
      throw new PortError(
        "connector.unreadable",
        "LinkedIn's answer did not parse."
      );
    }
    return { id: said.data.sub, name: said.data.name ?? "" };
  };
  return {
    whoAmI: ({ access }, ctl) => whoAmI(access, ctl),
    async post({ access, text, visibility }, ctl) {
      const member = await whoAmI(access, ctl);
      const response = await deps
        .fetch(`${apiRoot}/ugcPosts`, {
          method: "POST",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${access.accessToken}`,
            "content-type": "application/json",
            "x-restli-protocol-version": "2.0.0",
          },
          body: JSON.stringify({
            author: `urn:li:person:${member.id}`,
            lifecycleState: "PUBLISHED",
            specificContent: {
              "com.linkedin.ugc.ShareContent": {
                shareCommentary: { text },
                shareMediaCategory: "NONE",
              },
            },
            visibility: {
              "com.linkedin.ugc.MemberNetworkVisibility":
                visibility === "connections" ? "CONNECTIONS" : "PUBLIC",
            },
          }),
          signal: signalFor(ctl),
        })
        .catch((cause: unknown) => {
          // It may have gone: never sent again on a guess.
          throw new PortError(
            "connector.unreachable",
            "LinkedIn did not answer.",
            {
              cause,
              retryable: false,
            }
          );
        });
      await response.body?.cancel();
      const id = response.headers.get("x-restli-id");
      if (response.status !== 201 || !id) throw errorOf(response.status);
      return { id, url: `https://www.linkedin.com/feed/update/${id}/` };
    },
  };
}
