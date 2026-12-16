/**
 * The web account (the face round, decisions FCO1 to FCO12): signing in with a number and a code
 * sent to the person's own chat, a welcome, and one account page with what is connected. Served by
 * the agent's server, because only this side may send to a chat and reach the composition.
 *
 * - `GET /account/signin` and `POST /account/signin`: the number. The answer is the same whether or
 *   not the number has an account; the code goes only to the chat of a person through the door.
 *   Rate-limited per address and per number.
 * - `GET /account/code` and `POST /account/code`: the code, good once, for 10 minutes, in the browser
 *   that asked (its own cookie), five wrong tries at most, compared in constant time. A right code
 *   opens a fresh session, confirmed, replacing any this browser held.
 * - `GET /account`: who, what is connected (`connectView`, the Mini App's own), Connect Google as
 *   the one pill where Google is offered, every other service this place can connect (a row only
 *   with positive proof: the gate says it can be connected here and the address it needs exists),
 *   and signing out. `GET /account/welcome` once, and only where Google is offered (WEB-3).
 * - `POST /account/connect`: a connect link minted by the Mini App's guarded path (`connectLink`),
 *   only where it can open, and on to its page; with no address for it, back to say so (WEB-1).
 *   The vendor's return to a browser signed in as the link's owner finishes without a code (FCO8).
 * - `GET /account/chat`: the signed-in browser on to its own chat, the nav's Chat (WEB-4).
 * - `GET /account/disconnect` asks; `POST /account/disconnect` disconnects and deletes, as chat does.
 * - `POST /account/signout`: every web session of the person ends.
 * - `POST /account/ops/signin` and `POST /account/ops/code`: a founder's sign-in for changes on the
 *   operator console (the registry design's D1, step 2; decision PRG117). Only a form an `/ops` page
 *   drew can ask, since it carries that sitting's signed ticket; the code goes only to a founder's own
 *   chat (`founderRefOfAccount`), in words of its own, and is keyed to the sitting; the right code
 *   sets the founder's cookie on `/ops`, signed under a key that takes both `OPS_ACCESS_TOKEN` and
 *   this server's own `BETTER_AUTH_SECRET`, so the token alone makes none (PRG125), bound to the
 *   sitting and the founder, and on the ledger first. Every answer is back to the console page,
 *   with how it stands as a closed code; the console's shared token is still asked for every page.
 *
 * Every form posts to our own origin and is refused from anywhere else (the app's check, FCO6); the
 * session cookie is Better Auth's (HttpOnly, SameSite=Lax, Secure on https). Nothing here logs a
 * number, a code, a token or anything a form sent.
 */
import { defineChannel, GET, POST } from "eve/channels";
import { openDoor } from "@compose/door";
import { ledgerKeyring, productionComposition } from "@compose/production";
import { accountCopy, agentAppsCopy } from "@config/copy";
import { webAccount } from "@config/settings";
import controlPlane from "@config/control-plane";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { connectorProviders, firstAbilitiesOf } from "@core/ports/connector";
import type { ConnectorProvider } from "@core/ports/connector";
import { emailOf } from "@core/portal/form";
import { callNameOf } from "@core/portal/infer";
import { maskedNumber, readTypedNumber } from "@core/portal/number";
import { maskedChatOf } from "@core/rights/copy";
import {
  incompleteWhat,
  isDisconnectStore,
  webDoneOf,
} from "@core/rights/disconnect";
import {
  artifactIdPattern,
  consoleActorOf,
} from "@core/control-plane/registry/types";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { connectorAccountsOf } from "@db/services/app";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { getAuth } from "@db/services/auth";
import { grantsOf, revokeGrant } from "@db/services/oauth-grants";
import { callNameOf as heldNameOf, setCallName } from "@db/services/portal";
import { takeRequestSlot } from "@db/services/request-windows";
import { patchUserProfile, readUserProfile } from "@db/services/user-profile";
import {
  checkSignInCode,
  dropSignInAttempt,
  endWebSessionsOf,
  openSignInAttempt,
  signInAttemptWaiting,
  signInMinutes,
} from "@db/services/web-sign-in";
import { accessScopeForUser } from "@shared/identity/access-scope";
import {
  founderCookie,
  mintFounderAccess,
  readSittingTicket,
} from "@shared/identity/founder-access";
import type { FounderSignInState } from "@shared/identity/founder-access";
import { operatorToken } from "@shared/identity/operator-access";
import { sourceOf } from "@shared/identity/request-source";
import {
  applicationOrigin,
  publicConnectOrigin,
} from "@shared/environment/origin";
import {
  formOf,
  fromOurPage,
  refused,
  seeOther,
} from "@agent/lib/account/requests";
import {
  numberMarketOf,
  numberOwnerOf,
  sendSignInCode,
  webPersonOf,
  webSessionOf,
} from "@agent/lib/account/web";
import type { WebPerson } from "@agent/lib/account/web";
import {
  accountHeaders,
  accountScreen,
  codeScreen,
  deleteCodeScreen,
  deleteScreen,
  detailScreen,
  disconnectAllScreen,
  disconnectScreen,
  endScreen,
  signInScreen,
  welcomeScreen,
  words,
} from "@agent/lib/account/pages";
import type {
  ConnectedRow,
  DetailsView,
  OfferedRow,
  ReachRow,
} from "@agent/lib/account/pages";
import {
  connectLink,
  disconnectFromApp,
  eraseFromWeb,
} from "@agent/lib/app/actions";
import { planeNow } from "@agent/lib/app/session";
import { connectOriginOf, connectView } from "@agent/lib/app/views";
import type { ConnectView } from "@agent/lib/app/views";
import { founderRefOfAccount } from "@agent/lib/founders";
import {
  disconnectStandIn,
  whatItAllows,
} from "@agent/lib/google-workspace/connect";
import { numberHashOf } from "@agent/lib/messaging/portal";
import { logFailure } from "@agent/lib/messaging/trace";
import { mcpAddress, servedIn } from "@agent/lib/mcp/served";
import {
  appNameOf,
  mintAppLink,
  moreAppsOf,
} from "@agent/lib/apps/connection/connect";
import type { MoreAppRow } from "@agent/lib/apps/connection/connect";
import { appDisconnectLine } from "@agent/lib/apps/connection/disconnect";
import type { AppDisconnect } from "@agent/lib/apps/connection/disconnect";

/** The browser's own sign-in attempt: its token, on this path only, gone with the attempt. */
const attemptCookie = "sign_in_attempt";

/** An app's sign-in waiting in this browser (`agent/channels/oauth.ts`): only its name is read. */
const oauthRequestCookie = "oauth_request";

/** How often each door may be asked (FCO5), from the one settings file. */
const { limits } = webAccount;

async function allowed(door: keyof typeof limits, source: string) {
  return takeRequestSlot(db, {
    ...limits[door],
    door: `account_${door}`,
    source,
    now: Date.now(),
  }).catch(() => false);
}

/** Over https a cookie says so. A development run on loopback has no https to say it on. */
function secureFlag() {
  try {
    return applicationOrigin().startsWith("https:") ? "; Secure" : "";
  } catch {
    return "";
  }
}

/** The browser's own attempt to delete the account (ACW5): its token, on the delete path only. */
const eraseCookie = "erase_attempt";

function eraseCookieOf(token: string, maxAge: number) {
  return `${eraseCookie}=${token}; Path=/account/delete; Max-Age=${String(maxAge)}; HttpOnly; SameSite=Strict${secureFlag()}`;
}

function attemptCookieOf(token: string, maxAge: number) {
  return `${attemptCookie}=${token}; Path=/account; Max-Age=${String(maxAge)}; HttpOnly; SameSite=Strict${secureFlag()}`;
}

function cookieOf(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** The country a number typed without its `+` is read in: the browser's own language region. */
function countryOfRequest(request: Request) {
  const first = (request.headers.get("accept-language") ?? "")
    .split(",")[0]
    ?.trim();
  const region = /^[a-z]{2,3}-([A-Z]{2})\b/iu.exec(first ?? "")?.[1];
  return region?.toUpperCase();
}

const busy = (status = 429) =>
  endScreen({
    title: accountCopy.busyHeading,
    heading: accountCopy.busyHeading,
    body: accountCopy.busyBody,
    link: { href: "/account/signin", label: accountCopy.signInAgain },
    status,
  });

const startAgain = { href: "/account/signin", label: accountCopy.newCode };

// Signing in ---------------------------------------------------------------------------------

async function askForCode(request: Request) {
  if (!fromOurPage(request)) return refused();
  if (!(await allowed("signin", sourceOf(request, "account_signin")))) {
    return busy();
  }
  const form = await formOf(request);
  const typed = form?.get("number")?.trim() ?? "";
  const number = readTypedNumber(typed, countryOfRequest(request));
  if (number?.valid !== true) {
    return signInScreen({
      typed: typed.slice(0, 24),
      error: accountCopy.invalidNumber,
      status: 400,
    });
  }
  const market = await numberMarketOf(number.e164);
  // Not open: the list and its rollout only where the market keeps one, which the /waitlist page
  // itself would keep; a held, refused or switched-off country, or a number no market places, is
  // told it is not available, with no list (ruling R6; UIV3).
  if (!market.open) {
    return market.list
      ? endScreen({
          title: accountCopy.notOpenListHeading,
          heading: accountCopy.notOpenListHeading,
          body: words(accountCopy.notOpenListBody),
          link: { href: "/waitlist", label: accountCopy.waitlist },
        })
      : endScreen({
          title: accountCopy.notOpenHeading,
          heading: accountCopy.notOpenHeading,
          body: words(accountCopy.notOpenBody),
          link: { href: "/account/signin", label: accountCopy.otherNumber },
        });
  }
  const numberHash = numberHashOf(number.e164);
  if (!(await allowed("number", numberHash))) return busy();
  const owner = await numberOwnerOf(number.e164);
  const attempt = await openSignInAttempt(db, {
    numberHash,
    userId: owner,
    now: Date.now(),
    replacing: cookieOf(request, attemptCookie),
  });
  if (owner !== undefined) {
    // Not waited for: the page answers in the same time whether or not a code goes (FCO5).
    void sendSignInCode({
      userId: owner,
      attemptId: attempt.id,
      code: attempt.code,
      minutes: attempt.minutes,
    }).catch((cause: unknown) => {
      logFailure("sign-in code", cause);
    });
  }
  const headers = new Headers();
  headers.append(
    "set-cookie",
    attemptCookieOf(attempt.token, attempt.minutes * 60)
  );
  return seeOther("/account/code", headers);
}

async function showCode(request: Request) {
  const token = cookieOf(request, attemptCookie) ?? "";
  if (!(await signInAttemptWaiting(db, token, new Date()))) {
    return endScreen({
      title: accountCopy.goneHeading,
      heading: accountCopy.goneHeading,
      body: words(accountCopy.goneBody, { minutes: String(signInMinutes) }),
      link: startAgain,
      status: 410,
    });
  }
  return codeScreen({ minutes: signInMinutes });
}

/**
 * Where a fresh sign-in lands: the welcome while nothing is connected and Google could be, the
 * account otherwise. With no fixed connect address nothing could connect, so no welcome offers it
 * (WEB-3); the welcome itself asks the gate.
 */
async function landingOf(userId: string) {
  if (publicConnectOrigin() === undefined) return "/account";
  const accounts = await connectorAccountsOf(db, userId).catch(() => []);
  return accounts.length === 0 ? "/account/welcome" : "/account";
}

async function enterCode(request: Request) {
  if (!fromOurPage(request)) return refused();
  if (!(await allowed("code", sourceOf(request, "account_code")))) {
    return busy();
  }
  const token = cookieOf(request, attemptCookie) ?? "";
  const form = await formOf(request);
  const code = (form?.get("code") ?? "").replaceAll(/\s/gu, "");
  const checked = await checkSignInCode(db, {
    token,
    code,
    now: new Date(),
  });
  const clear = new Headers();
  clear.append("set-cookie", attemptCookieOf("", 0));
  if (checked.outcome === "gone") {
    return endScreen({
      title: accountCopy.goneHeading,
      heading: accountCopy.goneHeading,
      body: words(accountCopy.goneBody, { minutes: String(signInMinutes) }),
      link: startAgain,
      status: 410,
      headers: clear,
    });
  }
  if (checked.outcome === "locked") {
    return endScreen({
      title: accountCopy.lockedHeading,
      heading: accountCopy.lockedHeading,
      body: accountCopy.lockedBody,
      link: startAgain,
      status: 429,
      headers: clear,
    });
  }
  // A number with no account has no code to get right: told what a wrong code is told.
  if (checked.outcome === "wrong" || checked.userId === undefined) {
    const left = checked.outcome === "wrong" ? checked.left : 1;
    return codeScreen({
      minutes: signInMinutes,
      error:
        left === 1
          ? accountCopy.wrongCodeLast
          : words(accountCopy.wrongCode, { left: String(left) }),
      status: 400,
    });
  }
  const userId = checked.userId;
  const before = await webSessionOf(request.headers);
  const auth = await getAuth();
  const opened = await auth.api.openWebSignIn({
    body: { userId, replacing: before?.token },
    headers: request.headers,
    returnHeaders: true,
  });
  for (const cookie of opened.headers.getSetCookie()) {
    clear.append("set-cookie", cookie);
  }
  // A sign-in an app started in this browser goes on to its page, which checks it (AGB-p3-3).
  if (cookieOf(request, oauthRequestCookie) !== undefined) {
    return seeOther("/oauth/consent", clear);
  }
  return seeOther(await landingOf(userId), clear);
}

// The account ----------------------------------------------------------------------------------

/** A signed-in person, or the sign-in screen in their way. */
async function signedIn(request: Request) {
  const person = await webPersonOf(request.headers);
  return person ?? seeOther("/account/signin");
}

/** Where a chat of theirs opens: the bot's link on Telegram, the line on iMessage. */
async function chatLinkOf(channel: ChannelId) {
  const door = await openDoor(productionComposition, channel).catch(
    () => undefined
  );
  const link = await door
    ?.reachLink?.({ market: "door", signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
  return link?.startsWith("https://") === true || link?.startsWith("sms:")
    ? link
    : undefined;
}

/**
 * A service offered here, with positive proof only (WEB-2): the gate says it can be connected for
 * this person here (`none`, never `notHere`), nothing of theirs is connected or lapsed there, and
 * the address its link needs exists. Anything else gets no row at all, not even a greyed one.
 */
const offeredHere = (card: {
  readonly status: string;
  readonly provider: ConnectorProvider;
}) => card.status === "none" && connectOriginOf(card.provider) !== undefined;

const providerOf = (value: string | null | undefined) =>
  connectorProviders.find((provider) => provider === value);

const providerName = (provider: string) =>
  new Map<string, string>(
    Object.entries(controlPlane.copy.connect.providers)
  ).get(provider) ?? provider;

const noteOf = (
  done: string | null,
  provider: string | null,
  left: string | null = null
) => {
  const name = providerName(provider ?? "google");
  const rights = controlPlane.copy.rights;
  switch (done) {
    // The chat's own lines for a disconnect that did not go whole (finding 27).
    case "revoke_failed":
      return words(rights.disconnectRevokeFailed, { provider: name });
    case "held":
      return words(rights.disconnectHeld, { provider: name });
    // One of several accounts there: what was kept stays, as the chat says (SAF55, SAF43).
    case "kept_for_others":
      return words(rights.disconnectOthersKeep, { provider: name });
    case "incomplete": {
      const stores = (left ?? "").split(".").filter(isDisconnectStore);
      // Unfinished with no store named: the hold could not be read, so all of it was kept (120).
      return stores.length === 0
        ? words(rights.disconnectHoldUnread, { provider: name })
        : words(rights.disconnectIncomplete, {
            what: incompleteWhat(rights, name, stores),
          });
    }
    case "connected":
      return words(accountCopy.doneConnected, { provider: name });
    case "partial":
      return words(accountCopy.donePartial, { provider: name });
    case "disconnected":
      return words(accountCopy.doneDisconnected, { provider: name });
    case "agents":
      return words(agentAppsCopy.disconnectedHere);
    case "declined":
      return words(accountCopy.doneDeclined);
    case "failed":
      return words(accountCopy.doneFailed);
    // The Mini App's own line: nothing was minted, because the link could not have opened (WEB-1).
    case "noaddress":
      return words(controlPlane.copy.app.connectNoAddress);
    // The gate's refusal for one service, named only when it is one of ours.
    case "nothere": {
      const known = providerOf(provider);
      return known === undefined
        ? undefined
        : words(accountCopy.doneNotHere, { provider: providerName(known) });
    }
    default:
      return undefined;
  }
};

/**
 * The chats they can open from here (ACW1): theirs on this channel and any other channel linked to
 * them, each only where its door makes a link (positive proof), their own first.
 */
async function reachOf(view: ConnectView): Promise<readonly ReachRow[]> {
  const theirs = view.channels.filter(
    (line) => line.state === "here" || line.state === "linked"
  );
  const opened = await Promise.all(
    theirs.map(async (line) => {
      const channel = channelIdSchema.safeParse(line.channel);
      if (!channel.success) return undefined;
      const link = await chatLinkOf(channel.data);
      return link === undefined
        ? undefined
        : {
            channel: channel.data,
            name: line.name,
            here: line.state === "here",
          };
    })
  );
  return opened
    .filter((chat) => chat !== undefined)
    .toSorted((a, b) => Number(b.here) - Number(a.here))
    .map(({ channel, name }) => ({ channel, name }));
}

/** Their profile's scope, as the chat's own memory of their details keeps it. */
const scopeOfPerson = (person: WebPerson) =>
  accessScopeForUser(`better-auth:${person.userId}`);

/**
 * Their details (ACW3): what they asked to be called (the sign-up page's name, or their own words
 * since), the number their chat proved, masked, and the email the chat knows as theirs.
 */
async function detailsOf(person: WebPerson): Promise<DetailsView> {
  const [name, profile] = await Promise.all([
    heldNameOf(db, person.channel, person.externalId).catch(
      (cause: unknown) => {
        logFailure("account name", cause);
        return undefined;
      }
    ),
    readUserProfile(scopeOfPerson(person)).catch((cause: unknown) => {
      logFailure("account profile", cause);
      return undefined;
    }),
  ]);
  return {
    name: name ?? undefined,
    phone:
      person.chat.phoneE164 === null
        ? undefined
        : maskedNumber(person.chat.phoneE164),
    email: profile?.email ?? undefined,
  };
}

/** The note for a detail just saved, from what is held now (no value rides the address back). */
function detailNoteOf(done: string | null, details: DetailsView) {
  if (done === "name" && details.name !== undefined) {
    return words(accountCopy.doneName, { value: details.name });
  }
  if (done === "email") return words(accountCopy.doneEmail);
  return undefined;
}

async function showAccount(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const plane = await planeNow();
  const view = await connectView(person, plane);
  const url = new URL(request.url);
  // Other apps (the apps round): nothing at all where the gate refuses the port.
  const [more, reach, details, agentApps, agentAppsAddress] = await Promise.all(
    [
      moreAppsOf(person).catch((cause: unknown) => {
        logFailure("more apps", cause);
        return [];
      }),
      reachOf(view).catch((cause: unknown) => {
        logFailure("account reach", cause);
        return [];
      }),
      detailsOf(person),
      // AI apps connected to our MCP server, each with its Disconnect, wherever any is (AGB-p3-5).
      grantsOf(db, person.userId, new Date())
        .then((grants) =>
          grants.map((grant) => ({
            grantId: grant.grantId,
            name: grant.clientName,
            host: grant.clientHost,
          }))
        )
        .catch((cause: unknown) => {
          logFailure("agent apps", cause);
          return [];
        }),
      // Our MCP server's address, with how to connect their own AI app, where the gate serves it to
      // them, asked as them (SXS2-C2-13). A gate that cannot be read, however it fails, shows none.
      agentAppsAddressOf(person).catch((cause: unknown) => {
        logFailure("agent apps", cause);
        return undefined;
      }),
    ]
  );
  const rows: ConnectedRow[] = view.connectors.flatMap((card) =>
    card.accounts.map((account) => ({
      provider: card.provider,
      account: account.account,
      name:
        account.account === "primary"
          ? card.name
          : `${card.name} (${account.account})`,
      allows: account.allows,
      lapsed: account.status !== "active",
      // A Reconnect posts the same connect, so it stands on the same proof as a new one: the
      // gate's own word here and the address its link needs (UIV2).
      reconnect:
        card.connectable && connectOriginOf(card.provider) !== undefined,
    }))
  );
  // Every service offered here is a row of the one list, Google first by the connectors' order
  // (ACW2): Google is no longer a pill of its own.
  const offered: OfferedRow[] = view.connectors
    .filter((card) => offeredHere(card))
    .map((card) => ({
      provider: card.provider,
      name: card.name,
      allows: whatItAllows(firstAbilitiesOf(card.provider)),
      byKey: card.byKey,
    }));
  // Why nothing is offered, where nothing is: a service the gate allows has no address to open
  // on, or the gate allows none here at all. Said only when it is so.
  const closed =
    offered.length > 0
      ? undefined
      : view.connectors.some((card) => card.status === "none")
        ? "noAddress"
        : view.connectors.every((card) => card.status === "notHere")
          ? "notHere"
          : undefined;
  const done = url.searchParams.get("done");
  return accountScreen({
    chat: maskedChatOf(person.chat),
    reach,
    mail: view.mail?.address,
    details,
    rows,
    offered,
    closed,
    more,
    agentApps,
    mcpAddress: agentAppsAddress,
    note:
      detailNoteOf(done, details) ??
      (await allNoteOf(person, url.searchParams)) ??
      (await appNoteOf(person, url.searchParams)) ??
      noteOf(
        done,
        url.searchParams.get("provider"),
        url.searchParams.get("left")
      ),
  });
}

/** The welcome offers Connect Google, so it shows only where Google is offered (WEB-3). */
async function showWelcome(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const view = await connectView(person, await planeNow());
  const google = view.connectors.find((card) => card.provider === "google");
  if (google === undefined || !offeredHere(google)) {
    return seeOther("/account");
  }
  return welcomeScreen();
}

/**
 * The nav's Chat (WEB-4): on to the person's own chat, a link the door makes (the bot's on
 * Telegram, the line's on iMessage), and back to the account where it makes none.
 */
async function openChat(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  // A chat named by the account page's row (ACW1), only where it is one of theirs; their own
  // chat otherwise.
  const via = channelIdSchema.safeParse(
    new URL(request.url).searchParams.get("via")
  );
  if (via.success && via.data !== person.channel) {
    const view = await connectView(person, await planeNow());
    const theirs = view.channels.some(
      (line) => line.channel === via.data && line.state === "linked"
    );
    if (!theirs) return seeOther("/account");
    return seeOther((await chatLinkOf(via.data)) ?? "/account");
  }
  return seeOther((await chatLinkOf(person.channel)) ?? "/account");
}

/** Their own name for one of several accounts, as the Mini App takes it (WA3). */
const accountOf = (value: string | null | undefined) =>
  value !== null &&
  value !== undefined &&
  value !== "primary" &&
  /^[a-z0-9][a-z0-9-]{0,23}$/u.test(value)
    ? value
    : undefined;

async function connect(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const form = await formOf(request);
  const provider: ConnectorProvider | undefined = providerOf(
    form?.get("provider")
  );
  if (provider === undefined) return seeOther("/account");
  // The Mini App's guarded path: a link only where it can open (a key page behind our own TLS, an
  // OAuth return on a fixed address), and nothing minted otherwise (WEB-1).
  const linked = await connectLink(
    person,
    provider,
    accountOf(form?.get("account"))
  );
  if (!linked.ok && linked.reason === "no_address") {
    return seeOther("/account?done=noaddress");
  }
  // The gate refused it here (only in a race now that /account offers on its word, WEB-2): say
  // so, for that service, and not "try again", which would change nothing.
  if (!linked.ok) {
    return seeOther(`/account?done=nothere&provider=${provider}`);
  }
  // The connect link's own page: what it reaches, and Continue (FCO7).
  return seeOther(linked.url);
}

async function askDisconnect(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const url = new URL(request.url);
  const provider = providerOf(url.searchParams.get("provider"));
  if (provider === undefined) return seeOther("/account");
  const account = accountOf(url.searchParams.get("account"));
  return disconnectScreen({
    provider,
    account: account ?? "primary",
    name:
      account === undefined
        ? providerName(provider)
        : `${providerName(provider)} (${account})`,
  });
}

async function disconnect(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const form = await formOf(request);
  const provider = providerOf(form?.get("provider"));
  if (provider === undefined) return seeOther("/account");
  // The chat's own disconnect: access taken back, and what was kept of it deleted (CX30). The
  // note says what the receipt says: a revoke that failed, a hold or a store left is never
  // "disconnected and deleted" (finding 27).
  const { receipt } = await disconnectFromApp(
    person,
    provider,
    accountOf(form?.get("account"))
  );
  const done = webDoneOf(receipt);
  const left =
    done === "incomplete" ? `&left=${receipt.incomplete.join(".")}` : "";
  return seeOther(
    `/account?done=${done}&provider=${encodeURIComponent(provider)}${left}`
  );
}

// Other apps, through the connection service (the apps round, CMCMPCONN8) -------------------

/** A catalogue app's name as a form or an address may carry it; anything else is no app. */
const appOf = (value: string | null | undefined) =>
  value !== null &&
  value !== undefined &&
  /^[a-z0-9][a-z0-9_]{0,63}$/u.test(value)
    ? value
    : undefined;

/** How a disconnect came out, as the address back to `/account` carries it, and read back. */
const appResults = [
  "none",
  "pending",
  "revoked",
  "unsupported",
  "unsupported_key",
  "failed",
] as const;

function appResultOf(result: AppDisconnect): (typeof appResults)[number] {
  if (result.outcome !== "gone") return result.outcome;
  if (result.revoke === "unsupported" && result.byKey) return "unsupported_key";
  return result.revoke;
}

function appDisconnectOf(value: string | null): AppDisconnect | undefined {
  switch (value) {
    case "none":
      return { outcome: "none" };
    case "pending":
      return { outcome: "pending" };
    case "revoked":
    case "unsupported":
    case "failed":
      return { outcome: "gone", revoke: value, byKey: false };
    case "unsupported_key":
      return { outcome: "gone", revoke: "unsupported", byKey: true };
    default:
      return undefined;
  }
}

/** The note for another app, by its own name: its disconnect, or that it is not offered here. */
async function appNoteOf(person: WebPerson, query: URLSearchParams) {
  const app = appOf(query.get("app"));
  if (app === undefined) return undefined;
  const name = await appNameOf(person.market, app, person.subjectHash);
  if (query.get("done") === "appnothere") {
    return words(accountCopy.doneNotHere, { provider: name });
  }
  if (query.get("done") !== "app") return undefined;
  const result = appDisconnectOf(query.get("result"));
  return result === undefined ? undefined : appDisconnectLine(result, name);
}

async function connectApp(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const app = appOf((await formOf(request))?.get("app"));
  if (app === undefined) return seeOther("/account");
  // Only an app offered to them here, and only where its link can open; nothing minted otherwise.
  const linked = await mintAppLink(person, app);
  if (linked.ok) return seeOther(linked.url);
  return seeOther(
    linked.reason === "no_address"
      ? "/account?done=noaddress"
      : `/account?done=appnothere&app=${app}`
  );
}

async function askDisconnectApp(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const app = appOf(new URL(request.url).searchParams.get("app"));
  if (app === undefined) return seeOther("/account");
  return disconnectScreen({
    provider: app,
    account: "primary",
    name: await appNameOf(person.market, app, person.subjectHash),
    app,
  });
}

async function disconnectAppHere(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const app = appOf((await formOf(request))?.get("app"));
  if (app === undefined) return seeOther("/account");
  // Unusable at once; gone here only once the service has answered (the review's finding). An
  // Outlook our own tools read takes what they kept with it, and owes its sessions an end (OLK14).
  const result = await disconnectStandIn({
    userId: person.userId,
    subjectHash: person.subjectHash,
    market: person.market,
    app,
  });
  return seeOther(`/account?done=app&result=${appResultOf(result)}&app=${app}`);
}

/** An AI app connected to our MCP server, disconnected: its access ends at once (AGB-p3-5). */
async function disconnectAgentApp(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const grantId = (await formOf(request))?.get("grant") ?? "";
  const done = await revokeGrant(db, { userId: person.userId, grantId });
  return seeOther(done ? "/account?done=agents" : "/account");
}

// Their details (ACW3) ---------------------------------------------------------------------------

async function askName(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const held = await heldNameOf(db, person.channel, person.externalId);
  return detailScreen({ kind: "name", value: held ?? undefined });
}

/**
 * Their name, as they would like to be called: read as the sign-up page reads one (`callNameOf`),
 * and kept as their own words, which nothing a channel says replaces.
 */
async function saveName(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed("details", person.subjectHash))) return busy();
  const typed = (await formOf(request))?.get("value") ?? "";
  const name = callNameOf(typed);
  if (name === undefined) {
    return detailScreen({
      kind: "name",
      value: typed.slice(0, 40),
      error: accountCopy.nameInvalid,
      status: 400,
    });
  }
  await setCallName(db, {
    channel: person.channel,
    externalId: person.externalId,
    name,
    source: "stated",
  });
  return seeOther("/account?done=name");
}

async function askEmail(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const profile = await readUserProfile(scopeOfPerson(person));
  return detailScreen({ kind: "email", value: profile.email ?? undefined });
}

/**
 * The email the chat knows as theirs (the profile its memory of their details keeps). It is a
 * detail they tell me, as they could in chat: never a way to sign in, which is only their chat.
 */
async function saveEmail(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed("details", person.subjectHash))) return busy();
  const typed = (await formOf(request))?.get("value") ?? "";
  const email = emailOf(typed);
  if (email === undefined) {
    return detailScreen({
      kind: "email",
      value: typed.slice(0, 254),
      error: accountCopy.emailInvalid,
      status: 400,
    });
  }
  await patchUserProfile(scopeOfPerson(person), { email });
  return seeOther("/account?done=email");
}

// Every app at once (ACW4) -------------------------------------------------------------------------

/** What of theirs a disconnect of everything takes: each account held, and each other app. */
async function everythingConnectedOf(person: WebPerson) {
  const [accounts, more] = await Promise.all([
    connectorAccountsOf(db, person.userId),
    moreAppsOf(person).catch((cause: unknown): readonly MoreAppRow[] => {
      logFailure("more apps", cause);
      return [];
    }),
  ]);
  const held = accounts.flatMap((row) => {
    const provider = providerOf(row.provider);
    return provider === undefined
      ? []
      : [{ provider, account: accountOf(row.account) }];
  });
  const apps = more.filter((app) => app.state !== "none");
  return { held, apps };
}

/** Names as a sentence lists them: "Google, Slack and HubSpot". */
const listed = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

async function askDisconnectAll(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const { held, apps } = await everythingConnectedOf(person);
  const names = [
    ...new Set([
      ...held.map(({ provider }) => providerName(provider)),
      ...apps.map((app) => app.name),
    ]),
  ];
  if (names.length === 0) return seeOther("/account?done=all-disconnected");
  return disconnectAllScreen({ names: listed(names) });
}

/**
 * Every app disconnected and what was kept of it deleted, each by the same path as its own row:
 * the chat's disconnect with its receipt for an account, the connection service's for an app. A
 * receipt that is not whole is said by name, never as "deleted" (finding 27).
 */
async function disconnectEverything(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const { held, apps } = await everythingConnectedOf(person);
  if (held.length === 0 && apps.length === 0) {
    return seeOther("/account?done=all-disconnected");
  }
  const left = new Set<string>();
  for (const { provider, account } of held) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One account at a time, as the chat does.
    const { receipt } = await disconnectFromApp(person, provider, account);
    // An account before the last at its provider keeps what was kept for the last one, which takes
    // it: only that last one's receipt says whether it all went (SAF55).
    const done = webDoneOf(receipt);
    if (done !== "disconnected" && done !== "kept_for_others") {
      left.add(provider);
    }
  }
  const appsLeft = new Set<string>();
  for (const app of apps) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const result = await disconnectStandIn({
      userId: person.userId,
      subjectHash: person.subjectHash,
      market: person.market,
      app: app.app,
    });
    if (result.outcome === "pending") appsLeft.add(app.app);
  }
  if (left.size === 0 && appsLeft.size === 0) {
    return seeOther("/account?done=all");
  }
  const query = new URLSearchParams({
    done: "partly-disconnected",
    left: [...left].join("."),
    apps: [...appsLeft].join("."),
  });
  return seeOther(`/account?${query.toString()}`);
}

/** The note after every app was disconnected: whole, or which did not finish, by name. */
async function allNoteOf(person: WebPerson, query: URLSearchParams) {
  switch (query.get("done")) {
    case "all":
      return words(accountCopy.doneAll);
    case "all-disconnected":
      return words(accountCopy.doneAllNone);
    case "partly-disconnected": {
      const providers = (query.get("left") ?? "")
        .split(".")
        .flatMap((value) => {
          const provider = providerOf(value);
          return provider === undefined ? [] : [providerName(provider)];
        });
      const apps = await Promise.all(
        (query.get("apps") ?? "")
          .split(".")
          .flatMap((value) => {
            const app = appOf(value);
            return app === undefined ? [] : [app];
          })
          .map((app) => appNameOf(person.market, app, person.subjectHash))
      );
      const names = [...providers, ...apps];
      return names.length === 0
        ? undefined
        : words(accountCopy.doneAllPartial, { names: listed(names) });
    }
    default:
      return undefined;
  }
}

// Deleting the account (ACW5) ----------------------------------------------------------------------

async function askDelete(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  return deleteScreen();
}

const noChat = () =>
  endScreen({
    title: accountCopy.deleteTitle,
    heading: accountCopy.deleteNoChatHeading,
    body: words(accountCopy.deleteNoChatBody),
    link: { href: "/account", label: accountCopy.keepAccount },
    status: 409,
  });

/**
 * The yes to delete is a fresh code sent to their own chat, as signing in is: kept like a sign-in
 * attempt but for this purpose alone, in this browser's own cookie on the delete path. Where no
 * chat can be sent to, nothing is kept and the page says to ask in chat.
 */
async function sendDeleteCode(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed("erase", person.subjectHash))) return busy();
  const attempt = await openSignInAttempt(db, {
    numberHash: person.subjectHash,
    userId: person.userId,
    now: Date.now(),
    replacing: cookieOf(request, eraseCookie),
    purpose: "erase",
  });
  const sent = await sendSignInCode({
    userId: person.userId,
    attemptId: attempt.id,
    code: attempt.code,
    minutes: attempt.minutes,
    purpose: "erase",
  }).catch((cause: unknown) => {
    logFailure("delete code", cause);
    return false;
  });
  if (!sent) {
    await dropSignInAttempt(db, attempt.token);
    return noChat();
  }
  const headers = new Headers();
  headers.append(
    "set-cookie",
    eraseCookieOf(attempt.token, attempt.minutes * 60)
  );
  return seeOther("/account/delete/code", headers);
}

const deleteAgain = { href: "/account/delete", label: accountCopy.newCode };

async function showDeleteCode(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const token = cookieOf(request, eraseCookie) ?? "";
  if (!(await signInAttemptWaiting(db, token, new Date()))) {
    return endScreen({
      title: accountCopy.goneHeading,
      heading: accountCopy.goneHeading,
      body: words(accountCopy.goneBody, { minutes: String(signInMinutes) }),
      link: deleteAgain,
      status: 410,
    });
  }
  return deleteCodeScreen({ minutes: signInMinutes });
}

/**
 * The code from their chat, typed in the browser that asked, signed in as the same person: then,
 * and only then, the chat's own erasure starts, every web session of theirs ends, and the page
 * says it has begun. A code for anyone else, or for signing in, deletes nothing (fail closed).
 */
async function confirmDelete(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed("code", sourceOf(request, "account_delete")))) {
    return busy();
  }
  const token = cookieOf(request, eraseCookie) ?? "";
  const code = ((await formOf(request))?.get("code") ?? "").replaceAll(
    /\s/gu,
    ""
  );
  const checked = await checkSignInCode(db, {
    token,
    code,
    now: new Date(),
    purpose: "erase",
  });
  const headers = new Headers();
  headers.append("set-cookie", eraseCookieOf("", 0));
  if (checked.outcome === "wrong") {
    return deleteCodeScreen({
      minutes: signInMinutes,
      error:
        checked.left === 1
          ? accountCopy.wrongCodeLast
          : words(accountCopy.wrongCode, { left: String(checked.left) }),
      status: 400,
    });
  }
  if (checked.outcome === "locked") {
    return endScreen({
      title: accountCopy.lockedHeading,
      heading: accountCopy.lockedHeading,
      body: accountCopy.lockedBody,
      link: deleteAgain,
      status: 429,
      headers,
    });
  }
  if (checked.outcome === "gone" || checked.userId !== person.userId) {
    return endScreen({
      title: accountCopy.goneHeading,
      heading: accountCopy.goneHeading,
      body: words(accountCopy.goneBody, { minutes: String(signInMinutes) }),
      link: deleteAgain,
      status: 410,
      headers,
    });
  }
  const started = await eraseFromWeb(person, await planeNow());
  if (!started.ok) return noChat();
  // Every web session of theirs ends, this browser's cookie cleared the way Better Auth set it.
  const auth = await getAuth();
  const out = await auth.api
    .signOut({ headers: request.headers, returnHeaders: true })
    .catch(() => undefined);
  for (const cookie of out?.headers.getSetCookie() ?? []) {
    headers.append("set-cookie", cookie);
  }
  await endWebSessionsOf(db, person.userId);
  return endScreen({
    title: accountCopy.deletedTitle,
    heading: accountCopy.deletedHeading,
    body: words(accountCopy.deletedBody),
    link: { href: "/", label: accountCopy.deletedLink },
    headers,
  });
}

async function signOut(request: Request) {
  if (!fromOurPage(request)) return refused();
  const headers = new Headers();
  const held = await webSessionOf(request.headers);
  if (held !== undefined) {
    const auth = await getAuth();
    // Clears this browser's cookie the way Better Auth set it, then ends every other session too.
    const out = await auth.api
      .signOut({ headers: request.headers, returnHeaders: true })
      .catch(() => undefined);
    for (const cookie of out?.headers.getSetCookie() ?? []) {
      headers.append("set-cookie", cookie);
    }
    await endWebSessionsOf(db, held.userId);
  }
  await dropSignInAttempt(db, cookieOf(request, attemptCookie) ?? "");
  headers.append("set-cookie", attemptCookieOf("", 0));
  return seeOther("/account/signin?out=1", headers);
}

async function showSignIn(request: Request) {
  if (await webPersonOf(request.headers)) return seeOther("/account");
  if (new URL(request.url).searchParams.get("out") === "1") {
    return endScreen({
      title: accountCopy.signedOutTitle,
      heading: accountCopy.signedOutHeading,
      body: accountCopy.signedOutBody,
      link: { href: "/account/signin", label: accountCopy.signInAgain },
    });
  }
  return signInScreen({});
}

// A founder's sign-in for the operator console's changes (D1, step 2; decision PRG117) -----------

/** This browser's console sign-in attempt: its token, on these two routes only. */
const consoleAttemptCookie = "console_sign_in_attempt";

function consoleAttemptCookieOf(token: string, maxAge: number) {
  return `${consoleAttemptCookie}=${token}; Path=/account/ops; Max-Age=${String(maxAge)}; HttpOnly; SameSite=Strict${secureFlag()}`;
}

/**
 * Back to the artifact the founder was on, or the registry's list, with how it stands. The address
 * is ours: an artifact's id by its pattern, or nothing.
 */
function backToConsole(
  form: URLSearchParams | undefined,
  state: FounderSignInState,
  headers = new Headers(),
  left?: number
) {
  const artifact = form?.get("back") ?? "";
  const page = artifactIdPattern.test(artifact) ? `/${artifact}` : "";
  return seeOther(
    `/ops/prompts${page}?founder=${state}${left === undefined ? "" : `&left=${String(left)}`}`,
    headers
  );
}

const noConsole = () =>
  new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

/**
 * The number, from a console page's own form with its sitting's ticket. A code goes only to a
 * founder's own chat; the answer is the same whoever's number it is, or nobody's.
 */
async function askForConsoleCode(request: Request) {
  if (operatorToken() === undefined) return noConsole();
  if (!fromOurPage(request)) return refused();
  const form = await formOf(request);
  if (!(await allowed("console", sourceOf(request, "account_console")))) {
    return backToConsole(form, "busy");
  }
  const now = Date.now();
  const sitting = readSittingTicket(form?.get("ticket"), now);
  if (sitting === undefined) return backToConsole(form, "expired");
  const number = readTypedNumber(
    (form?.get("number") ?? "").trim(),
    countryOfRequest(request)
  );
  if (number?.valid !== true) return backToConsole(form, "number");
  const numberHash = numberHashOf(number.e164);
  if (!(await allowed("number", numberHash))) {
    return backToConsole(form, "busy");
  }
  const owner = await numberOwnerOf(number.e164);
  const founder =
    owner === undefined ? undefined : await founderRefOfAccount(owner);
  // Anyone else's attempt holds nobody, as a number with no account does: no code can open it.
  const attempt = await openSignInAttempt(db, {
    numberHash,
    userId: founder === undefined ? undefined : owner,
    now,
    replacing: cookieOf(request, consoleAttemptCookie),
    door: { kind: "console", sitting: sitting.id },
  });
  if (founder !== undefined && owner !== undefined) {
    // Not waited for: the page answers in the same time whether or not a code goes (FCO5).
    void sendSignInCode({
      userId: owner,
      attemptId: attempt.id,
      code: attempt.code,
      minutes: attempt.minutes,
      door: "console",
    }).catch((cause: unknown) => {
      logFailure("console sign-in code", cause);
    });
  }
  const headers = new Headers();
  headers.append(
    "set-cookie",
    consoleAttemptCookieOf(attempt.token, attempt.minutes * 60)
  );
  return backToConsole(form, "code", headers);
}

/**
 * The code, for the sitting that asked. The right one, for someone INTERNAL_SUBJECTS still lists as
 * a founder, writes the sign-in to the ledger and only then sets the founder's cookie on `/ops`.
 */
async function enterConsoleCode(request: Request) {
  if (operatorToken() === undefined) return noConsole();
  if (!fromOurPage(request)) return refused();
  const form = await formOf(request);
  if (!(await allowed("console", sourceOf(request, "account_console")))) {
    return backToConsole(form, "busy");
  }
  const now = Date.now();
  const headers = new Headers();
  headers.append("set-cookie", consoleAttemptCookieOf("", 0));
  const sitting = readSittingTicket(form?.get("ticket"), now);
  if (sitting === undefined) return backToConsole(form, "expired", headers);
  const checked = await checkSignInCode(db, {
    token: cookieOf(request, consoleAttemptCookie) ?? "",
    code: (form?.get("code") ?? "").replaceAll(/\s/gu, ""),
    now: new Date(now),
    door: { kind: "console", sitting: sitting.id },
  });
  if (checked.outcome === "gone") return backToConsole(form, "gone", headers);
  if (checked.outcome === "locked") {
    return backToConsole(form, "locked", headers);
  }
  // Nobody's attempt has no code to get right: told what a wrong code is told.
  if (checked.outcome === "wrong" || checked.userId === undefined) {
    return backToConsole(
      form,
      "wrong",
      new Headers(),
      checked.outcome === "wrong" ? checked.left : 1
    );
  }
  const founder = await founderRefOfAccount(checked.userId);
  const access =
    founder === undefined
      ? undefined
      : mintFounderAccess({ sitting, founder, now });
  const keyring = ledgerKeyring();
  // No founder now, or no ledger to name them on: no say.
  if (founder === undefined || access === undefined || !keyring) {
    return backToConsole(form, "refused", headers);
  }
  await appendAuditEvent(
    db,
    {
      type: "operator.founder_signin",
      actor: { kind: "operator", id: consoleActorOf(founder) },
    },
    { keyring, now: () => now }
  );
  headers.append(
    "set-cookie",
    `${founderCookie.name}=${access.value}; Path=${founderCookie.path}; Max-Age=${String(access.maxAgeSeconds)}; HttpOnly; Secure; SameSite=Strict`
  );
  return backToConsole(form, "in", headers);
}

/** Each route, and the same quiet failure for any of them: nothing it held is logged. */
function guarded(name: string, run: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    try {
      return await run(request);
    } catch (cause) {
      console.error(`[account] ${name}: ${errorTagOf(cause)}`);
      return new Response(null, {
        status: 503,
        headers: { ...accountHeaders, "content-type": "text/plain" },
      });
    }
  };
}

export default defineChannel({
  routes: [
    GET("/account", guarded("account", showAccount)),
    GET("/account/signin", guarded("sign in", showSignIn)),
    POST("/account/signin", guarded("sign in", askForCode)),
    GET("/account/code", guarded("code", showCode)),
    POST("/account/code", guarded("code", enterCode)),
    GET("/account/welcome", guarded("welcome", showWelcome)),
    GET("/account/chat", guarded("chat", openChat)),
    POST("/account/connect", guarded("connect", connect)),
    GET("/account/disconnect", guarded("disconnect", askDisconnect)),
    POST("/account/disconnect", guarded("disconnect", disconnect)),
    POST("/account/apps/connect", guarded("connect app", connectApp)),
    GET(
      "/account/apps/disconnect",
      guarded("disconnect app", askDisconnectApp)
    ),
    POST(
      "/account/apps/disconnect",
      guarded("disconnect app", disconnectAppHere)
    ),
    POST(
      "/account/agents/disconnect",
      guarded("disconnect agent app", disconnectAgentApp)
    ),
    GET("/account/name", guarded("name", askName)),
    POST("/account/name", guarded("name", saveName)),
    GET("/account/email", guarded("email", askEmail)),
    POST("/account/email", guarded("email", saveEmail)),
    GET("/account/disconnect-all", guarded("disconnect all", askDisconnectAll)),
    POST(
      "/account/disconnect-all",
      guarded("disconnect all", disconnectEverything)
    ),
    GET("/account/delete", guarded("delete", askDelete)),
    POST("/account/delete", guarded("delete", sendDeleteCode)),
    GET("/account/delete/code", guarded("delete code", showDeleteCode)),
    POST("/account/delete/code", guarded("delete code", confirmDelete)),
    POST("/account/signout", guarded("sign out", signOut)),
    POST("/account/ops/signin", guarded("console sign in", askForConsoleCode)),
    POST("/account/ops/code", guarded("console code", enterConsoleCode)),
  ],
});

/**
 * Our MCP server's address for this person's own AI app, where the gate serves it to them, asked
 * as them (SXS2-C2-13), or undefined. A gate that throws as it is asked rejects, so the page shows
 * no address rather than failing.
 */
async function agentAppsAddressOf(person: WebPerson) {
  return (await servedIn(person.market, person.subjectHash))
    ? mcpAddress()
    : undefined;
}
