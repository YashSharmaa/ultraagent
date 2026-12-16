import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import { firstAbilitiesOf, providerAbilities } from "@core/ports/connector";
import { microsoftOauthDefinition } from "./definition";

const env = {
  MICROSOFT_OAUTH_CLIENT_ID: "00000000-contract-client",
  MICROSOFT_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

const claims = (body: Record<string, string>) =>
  `x.${Buffer.from(JSON.stringify(body)).toString("base64url")}.y`;

/** A work account in some organization's tenant. */
const workToken = claims({
  tid: "72f988bf-0000-0000-0000-000000000000",
  preferred_username: "ana@Clinic.Example",
});

describeAdapterContract("microsoft-oauth", {
  definition: microsoftOauthDefinition,
  env,
  expectedHost: "login.microsoftonline.com",
  market: "us",
  respond: () =>
    Response.json({
      access_token: "eyJ.contract",
      token_type: "Bearer",
      expires_in: 3599,
      refresh_token: "M.contract",
      scope: "https://graph.microsoft.com/Mail.Read openid email",
      id_token: workToken,
    }),
  exercise: async (port, ctl) => {
    await port.exchange(
      {
        code: "M.code",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://agent.example/connect/microsoft/callback",
      },
      ctl
    );
    await port.refresh({ refreshToken: "M.contract" }, ctl);
  },
});

describe("microsoft-oauth on the wire", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = (respond: () => Response) => {
    const sent: { url: string; body: string }[] = [];
    const port = microsoftOauthDefinition.create({
      env,
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        sent.push({ url: request.url, body: await request.text() });
        return respond();
      },
    });
    return { port, sent };
  };

  it("asks for reading alone, with PKCE and offline access, on the common tenant", async () => {
    const { port } = portWith(() => new Response(null));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s1",
          codeChallenge: "c1",
          redirectUri: "https://agent.example/connect/microsoft/callback",
          abilities: ["mail.read", "calendar.read"],
        },
        ctl
      )
    );
    expect(url.host).toBe("login.microsoftonline.com");
    expect(url.pathname).toBe("/common/oauth2/v2.0/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_mode")).toBe("query");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "offline_access",
      "https://graph.microsoft.com/Mail.Read",
      "https://graph.microsoft.com/Calendars.Read",
    ]);
  });

  it("asks for one write scope for drafts and organizing, and refuses what it cannot allow", async () => {
    const { port } = portWith(() => new Response(null));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri: "https://a.example/cb",
          abilities: ["mail.draft", "mail.organize"],
        },
        ctl
      )
    );
    expect(
      url.searchParams
        .get("scope")
        ?.split(" ")
        .filter((scope) => scope.includes("Mail"))
    ).toEqual(["https://graph.microsoft.com/Mail.ReadWrite"]);
    await expect(
      port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri: "https://a.example/cb",
          abilities: ["contacts.read", "chat.read"],
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
  });

  it("reads what was granted, in either spelling, and an organization's domain but never a personal one", async () => {
    const { port, sent } = portWith(() =>
      Response.json({
        access_token: "a",
        expires_in: "60",
        refresh_token: "r",
        scope: "Mail.ReadWrite https://graph.microsoft.com/Calendars.Read",
        id_token: workToken,
      })
    );
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(grant.abilities).toEqual([
      "calendar.read",
      "mail.draft",
      "mail.organize",
      "mail.read",
    ]);
    expect(grant.organizationDomain).toBe("clinic.example");
    expect(grant.accountShown).toBe("ana@Clinic.Example");
    expect(grant.expiresAt).toBe(61_000);
    expect(sent[0]?.body).toContain("code_verifier=v");

    const personal = portWith(() =>
      Response.json({
        access_token: "a",
        expires_in: 60,
        scope: "Mail.Read",
        id_token: claims({
          tid: "9188040d-6c67-4c5b-b112-36a304b66dad",
          preferred_username: "ana@outlook.example",
        }),
      })
    );
    const own = await personal.port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(own.organizationDomain).toBeUndefined();
  });

  it("never asks for OneDrive and SharePoint files until MICROSOFT_OAUTH_ADDED_SCOPES names a scope (GRF6)", async () => {
    const portOn = (added: string | undefined) => {
      const withAdded =
        added === undefined
          ? env
          : { ...env, MICROSOFT_OAUTH_ADDED_SCOPES: added };
      return microsoftOauthDefinition.create({
        env: withAdded,
        now: () => 1_000,
        routeFor: () => ({ model: "none" }),
        fetch: () => Promise.resolve(new Response(null)),
      });
    };
    const asked = async (added: string | undefined) => {
      const port = portOn(added);
      const url = await port
        .authorizeUrl(
          {
            state: "s",
            codeChallenge: "c",
            redirectUri: "https://a.example/cb",
            abilities: ["mail.read", "files.read", "files.write"],
          },
          ctl
        )
        .then((link) => new URL(link));
      return {
        files: (url.searchParams.get("scope") ?? "")
          .split(" ")
          .filter((scope) => scope.includes("Files")),
        // Files' own abilities: Teams waits on scopes of its own (B2TEAMS1, tested below).
        unaskable: ((await port.unaskable?.(ctl)) ?? []).filter((ability) =>
          ability.startsWith("files.")
        ),
      };
    };
    // Unset, empty, or naming something we do not know: no file scope, and both abilities wait.
    const unnamed = await Promise.all(
      [
        undefined,
        "",
        "Sites.ReadWrite.All https://evil.example/Files.ReadWrite",
      ].map(asked)
    );
    expect(unnamed).toEqual(
      unnamed.map(() => ({
        files: [],
        unaskable: ["files.read", "files.write"],
      }))
    );
    // A files ability alone, with nothing named, makes no link at all.
    await expect(
      portOn(undefined).authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri: "https://a.example/cb",
          abilities: ["files.write"],
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    expect(await asked("files.readwrite")).toEqual({
      files: ["https://graph.microsoft.com/Files.ReadWrite"],
      unaskable: [],
    });
    expect(
      await asked("https://graph.microsoft.com/Files.ReadWrite.All")
    ).toEqual({
      files: ["https://graph.microsoft.com/Files.ReadWrite.All"],
      unaskable: [],
    });
    // Both named: the narrower one is asked.
    expect((await asked("Files.ReadWrite.All, Files.ReadWrite")).files).toEqual(
      ["https://graph.microsoft.com/Files.ReadWrite"]
    );
  });

  it("reads a files grant, either spelling, as reading and writing files", async () => {
    const grants = await Promise.all(
      [
        "Files.ReadWrite",
        "https://graph.microsoft.com/Files.ReadWrite.All",
      ].map((scope) =>
        portWith(() =>
          Response.json({
            access_token: "a",
            expires_in: 60,
            scope: `Mail.Read ${scope}`,
          })
        ).port.exchange(
          { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
          ctl
        )
      )
    );
    for (const grant of grants) {
      expect(grant.abilities).toEqual([
        "files.read",
        "files.write",
        "mail.read",
      ]);
    }
  });

  it("says a refused refresh needs connecting again, and revoking reaches nothing", async () => {
    const { port, sent } = portWith(() =>
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );
    await expect(port.refresh({ refreshToken: "r" }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    const before = sent.length;
    await expect(port.revoke({ token: "r" }, ctl)).resolves.toBeUndefined();
    expect(sent.length).toBe(before);
  });
});

describe("microsoft-oauth's Teams abilities (B2TEAMS1, B2TEAMS2)", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portOn = (added: string | undefined, respond = () => new Response()) =>
    microsoftOauthDefinition.create({
      env:
        added === undefined
          ? env
          : { ...env, MICROSOFT_OAUTH_ADDED_SCOPES: added },
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.resolve(respond()),
    });
  const scopesAsked = async (
    added: string | undefined,
    abilities: Parameters<
      ReturnType<typeof portOn>["authorizeUrl"]
    >[0]["abilities"]
  ) =>
    (
      new URL(
        await portOn(added).authorizeUrl(
          {
            state: "s",
            codeChallenge: "c",
            redirectUri: "https://a.example/cb",
            abilities,
          },
          ctl
        )
      ).searchParams.get("scope") ?? ""
    )
      .split(" ")
      .filter((scope) => scope.startsWith("https://graph.microsoft.com/"))
      .map((scope) => scope.replace("https://graph.microsoft.com/", ""));
  const allTeams =
    "Chat.Read Team.ReadBasic.All Channel.ReadBasic.All ChatMessage.Send ChannelMessage.Send";

  // The held-out check: Outlook contacts were on no path, as our app asked for no Contacts.Read.
  it("asks for Contacts.Read only once the founders name it, and reads a grant of it as contacts (OWN68)", async () => {
    expect(await portOn(undefined).unaskable?.(ctl)).toContain("contacts.read");
    expect(
      await scopesAsked(undefined, ["mail.read", "contacts.read"])
    ).toEqual(["Mail.Read"]);
    expect(await portOn("Contacts.Read").unaskable?.(ctl)).not.toContain(
      "contacts.read"
    );
    expect(
      await scopesAsked("Contacts.Read", ["mail.read", "contacts.read"])
    ).toEqual(["Mail.Read", "Contacts.Read"]);
  });

  it("never asks for Teams until every scope of an ability is named, and then asks for all of them", async () => {
    // Nothing named, or only part of an ability's scopes: both wait, and no Teams scope is asked.
    const partly = await Promise.all(
      [undefined, "Chat.Read Team.ReadBasic.All"].map(async (added) => ({
        unaskable: (await portOn(added).unaskable?.(ctl)) ?? [],
        asked: await scopesAsked(added, [
          "mail.read",
          "chat.read",
          "chat.post",
        ]),
      }))
    );
    for (const { unaskable, asked } of partly) {
      expect(unaskable).toEqual(
        expect.arrayContaining(["chat.read", "chat.post"])
      );
      expect(asked).toEqual(["Mail.Read"]);
    }
    // Contacts wait on a scope of their own too (OWN68).
    expect(await portOn(allTeams).unaskable?.(ctl)).toEqual([
      "contacts.read",
      "files.read",
      "files.write",
    ]);
    expect(await scopesAsked(allTeams, ["chat.read", "chat.post"])).toEqual([
      "Chat.Read",
      "Team.ReadBasic.All",
      "Channel.ReadBasic.All",
      "ChatMessage.Send",
      "ChannelMessage.Send",
    ]);
    // Posting named alone waits for reading's scopes to matter only to reading.
    expect(
      await portOn("ChatMessage.Send ChannelMessage.Send").unaskable?.(ctl)
    ).toEqual(expect.not.arrayContaining(["chat.post"]));
  });

  it("keeps the first Microsoft link to mail and calendar, with Teams named or not", async () => {
    expect(firstAbilitiesOf("microsoft")).toEqual([
      "mail.read",
      "calendar.read",
    ]);
    expect(providerAbilities.microsoft).toEqual(
      expect.arrayContaining(["chat.read", "chat.post"])
    );
    // Slack's first link still reads its chats.
    expect(firstAbilitiesOf("slack")).toEqual(["chat.read"]);
    expect(await scopesAsked(allTeams, firstAbilitiesOf("microsoft"))).toEqual([
      "Mail.Read",
      "Calendars.Read",
    ]);
  });

  it("grants a Teams ability only where every one of its scopes came back", async () => {
    const granted = async (scope: string) =>
      (
        await portOn(allTeams, () =>
          Response.json({ access_token: "a", expires_in: 60, scope })
        ).exchange(
          { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
          ctl
        )
      ).abilities;
    expect(
      await granted(
        "Mail.Read Chat.Read https://graph.microsoft.com/Team.ReadBasic.All channel.readbasic.all ChatMessage.Send"
      )
    ).toEqual(["chat.read", "mail.read"]);
    expect(
      await granted("Mail.Read Chat.Read ChatMessage.Send ChannelMessage.Send")
    ).toEqual(["chat.post", "mail.read"]);
  });
});
