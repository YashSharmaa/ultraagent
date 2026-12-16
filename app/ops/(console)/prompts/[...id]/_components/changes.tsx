import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@web/components/ui/alert";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Label } from "@web/components/ui/label";
import { Textarea } from "@web/components/ui/textarea";
import { consoleActorOf } from "@core/control-plane/registry/types";
import type {
  ApprovalRow,
  Seed,
  VersionRow,
} from "@core/control-plane/registry/types";
import {
  founderFormTokenOf,
  sittingTicketOf,
} from "@shared/identity/founder-access";
import type {
  FounderChange,
  FounderSignInState,
} from "@shared/identity/founder-access";
import { Instant, ShownCode } from "../../../_components/cells";
import type { readConsoleFounder } from "../../../_lib/founder";
import { isWaitlistOutcome } from "../../../_lib/notice";
import type { Notice, WaitlistOutcome } from "../../../_lib/notice";

/** The sitting and the founder signed in to it, as `readConsoleFounder` reads them. */
type Access = NonNullable<Awaited<ReturnType<typeof readConsoleFounder>>>;

/** What each sign-in state says on the page, in the console's own words. */
const signInLines: Readonly<
  Record<Exclude<FounderSignInState, "wrong">, string>
> = {
  code: "If that number is a founder's, a six-digit code is on its way to their own chat. It works once, for 10 minutes, in this browser and this sitting.",
  gone: "That code ran out or was used. Ask for a new one.",
  locked: "Too many wrong codes. Ask for a new one.",
  busy: "Too many tries for now. Wait a while, then try again.",
  number: "That is not a mobile number. Type it with its country code.",
  expired: "This sitting has ended. Sign in to the console again first.",
  refused:
    "No changes can be made from this sign-in: that number is not a founder's now, or this server cannot name you on the ledger.",
  // Only ever shown with no founder's cookie here: a sign-in that did not reach this sitting.
  in: "That sign-in did not reach this sitting. Sign in again.",
};

function signInWords(state: FounderSignInState, left: number | undefined) {
  if (state !== "wrong") return signInLines[state];
  return left === 1
    ? "That code is not the one. One try left."
    : `That code is not the one. ${String(left ?? 1)} tries left.`;
}

/** A form with nothing hidden beyond its change and its token. */
const nothingHidden: Readonly<Record<string, string>> = {};

/** What a change came to, as the route sealed it into this page's address. */
function NoticeLine({ notice }: { readonly notice: Notice }) {
  const version =
    notice.version === undefined ? "the seed" : `v${String(notice.version)}`;
  // A lead's outcomes are the waitlist page's own (WLM35), and never sealed for an artifact here.
  const words: Record<Exclude<Notice["outcome"], WaitlistOutcome>, string> = {
    proposed: `Proposed as ${version}. It serves nowhere until it is approved and activated.`,
    approved: `${version} is approved.`,
    activated: `${version} serves at ${notice.scope ?? "all"} within 5 seconds.`,
    rolled_back: `${notice.scope ?? "all"} serves ${version} within 5 seconds.`,
    refused: "Nothing was changed:",
    signin: "A change takes a founder's sign-in first: nothing was changed.",
  };
  const { outcome } = notice;
  if (isWaitlistOutcome(outcome)) return null;
  return (
    <Alert variant={outcome === "refused" ? "destructive" : "success"}>
      <AlertDescription>
        <p>{words[outcome]}</p>
        {[...new Set(notice.lines)].map((line) => (
          <p className="type-compact-code whitespace-pre-wrap" key={line}>
            {line}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint === undefined ? null : (
        <p className="type-supporting-body text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

function Reason({ id }: { readonly id: string }) {
  return (
    <Field id={id} label="Why">
      <Input
        autoComplete="off"
        id={id}
        maxLength={1000}
        name="reason"
        required
      />
    </Field>
  );
}

function Scope({ id }: { readonly id: string }) {
  return (
    <Field
      hint="all, population:founder, population:tester, population:public, population:synthetic, or market:<id>."
      id={id}
      label="Where"
    >
      <Input
        autoComplete="off"
        defaultValue="population:founder"
        id={id}
        list="registry-scopes"
        name="scope"
        required
      />
    </Field>
  );
}

/** A founder's form: one change, on this artifact, with the token drawn for exactly that. */
function ChangeForm({
  id,
  change,
  token,
  hidden = nothingHidden,
  children,
}: {
  readonly id: string;
  readonly change: FounderChange;
  readonly token: string;
  readonly hidden?: Readonly<Record<string, string>>;
  readonly children: ReactNode;
}) {
  return (
    <form
      action={`/ops/prompts/change/${id}`}
      className="space-y-3 rounded-lg border p-3"
      method="post"
    >
      <input name="intent" type="hidden" value={change} />
      <input name="csrf" type="hidden" value={token} />
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} name={name} type="hidden" value={value} />
      ))}
      {children}
    </form>
  );
}

/** The founder's sign-in: their number, then the code their own chat was sent. */
function SignIn({
  id,
  ticket,
  state,
  left,
}: {
  readonly id: string;
  readonly ticket: string;
  readonly state: FounderSignInState | undefined;
  readonly left: number | undefined;
}) {
  const waiting = state === "code" || state === "wrong";
  return (
    <div className="space-y-3">
      <p className="type-supporting-body">
        A change here takes one of the founders: a six-digit code goes to your
        own chat, and it lets you make changes for this sitting alone, on the
        record as you.
      </p>
      {state === undefined ? null : (
        <Alert variant={waiting ? "information" : "destructive"}>
          <AlertDescription>{signInWords(state, left)}</AlertDescription>
        </Alert>
      )}
      {waiting ? (
        <form
          action="/account/ops/code"
          className="space-y-3 rounded-lg border p-3"
          method="post"
        >
          <input name="ticket" type="hidden" value={ticket} />
          <input name="back" type="hidden" value={id} />
          <Field id="founder-code" label="The code from your chat">
            <Input
              autoComplete="one-time-code"
              id="founder-code"
              inputMode="numeric"
              maxLength={7}
              name="code"
              required
            />
          </Field>
          <Button type="submit">Sign in to make changes</Button>
          <p className="type-supporting-body">
            <a className="underline" href={`/ops/prompts/${id}`}>
              Ask for a new code
            </a>
          </p>
        </form>
      ) : (
        <form
          action="/account/ops/signin"
          className="space-y-3 rounded-lg border p-3"
          method="post"
        >
          <input name="ticket" type="hidden" value={ticket} />
          <input name="back" type="hidden" value={id} />
          <Field
            hint="With its country code. The code goes only to a founder's own chat."
            id="founder-number"
            label="Your mobile number"
          >
            <Input
              autoComplete="tel"
              id="founder-number"
              inputMode="tel"
              maxLength={24}
              name="number"
              required
              type="tel"
            />
          </Field>
          <Button type="submit">Send me a code</Button>
        </form>
      )}
    </div>
  );
}

/**
 * The page's changes (the registry design's D1, step 2; decisions PRG117 to PRG121): a founder's
 * sign-in, then propose, approve, activate and roll back, each a plain form that posts to the one
 * route that takes them, with a token drawn for that change on this artifact in this sitting. No
 * script: every step is a form and a page. A kill stays a command.
 */
export function Changes({
  id,
  seed,
  seedText,
  versions,
  approvalsOf,
  servable,
  seen,
  access,
  state,
  left,
  notice,
}: {
  readonly id: string;
  readonly seed: Seed;
  readonly seedText: string | undefined;
  readonly versions: readonly VersionRow[];
  readonly approvalsOf: (version: number) => readonly ApprovalRow[];
  readonly servable: (version: number) => boolean;
  readonly seen: string;
  readonly access: Access;
  readonly state: FounderSignInState | undefined;
  readonly left: number | undefined;
  readonly notice: Notice | undefined;
}) {
  const { founder } = access;
  const ticket = sittingTicketOf(access.sitting);
  const tokenOf = (change: FounderChange) =>
    founder === undefined
      ? undefined
      : founderFormTokenOf({
          sitting: access.sitting.id,
          founder: founder.founder,
          artifactId: id,
          change,
        });
  const me =
    founder === undefined ? undefined : consoleActorOf(founder.founder);
  const proposeToken = tokenOf("propose");
  const approveToken = tokenOf("approve");
  const activateToken = tokenOf("activate");
  const rollbackToken = tokenOf("rollback");
  const takesWords =
    seed.class !== "safety" &&
    seed.kind !== "framework" &&
    seed.kind !== "frozen";
  return (
    <div className="space-y-3">
      <h2 className="type-section-title">Changes</h2>
      {notice === undefined ? null : <NoticeLine notice={notice} />}
      {founder === undefined || me === undefined ? (
        ticket === undefined ? (
          // The founder's values take the server's own secret as well as the token (PRG125).
          <p className="type-supporting-body text-muted-foreground">
            Changes here are off, since this server has no sign-in secret of its
            own. The commands below make the same changes.
          </p>
        ) : (
          <SignIn id={id} left={left} state={state} ticket={ticket} />
        )
      ) : (
        <div className="space-y-3">
          <p className="type-supporting-body">
            You make changes as <ShownCode value={me} /> until{" "}
            <Instant at={founder.expiresAt} />. Each is on the record as you,
            with your reason.
          </p>
          <datalist id="registry-scopes">
            <option value="all">Everywhere</option>
            <option value="population:founder">The founders</option>
            <option value="population:tester">The closed-beta testers</option>
            <option value="population:public">The public</option>
            <option value="population:synthetic">Synthetic runs</option>
          </datalist>
          {takesWords && proposeToken !== undefined ? (
            <ChangeForm change="propose" id={id} token={proposeToken}>
              <Field
                hint="The seed file as deployed. Change its words; its promise lines, slots and terms stay as they are."
                id="proposal"
                label="New wording, written as its seed file is"
              >
                <Textarea
                  className="type-compact-code"
                  defaultValue={seedText}
                  id="proposal"
                  name="text"
                  required
                  rows={16}
                  spellCheck={false}
                />
              </Field>
              <Reason id="propose-reason" />
              <Button type="submit">Propose</Button>
            </ChangeForm>
          ) : (
            <p className="type-supporting-body text-muted-foreground">
              {seed.class === "safety"
                ? "The safety class takes no new words from here: it only rolls back to its seed."
                : "Pinned: it takes no new words from here."}
            </p>
          )}
          {versions.map((version) => {
            const number = String(version.version);
            const mine = version.proposedBy === me;
            const approved = approvalsOf(version.version).some(
              (approval) => approval.approvedBy === me
            );
            return (
              <div className="space-y-3" key={`change-${number}`}>
                <h3 className="type-label">Version {number}</h3>
                {approveToken === undefined || approved ? null : (
                  <ChangeForm
                    change="approve"
                    hidden={{ version: number }}
                    id={id}
                    token={approveToken}
                  >
                    <Reason id={`approve-reason-${number}`} />
                    {mine && version.class === "behaviour" ? (
                      <div className="flex items-center gap-2">
                        <input
                          id={`approve-solo-${number}`}
                          name="solo"
                          type="checkbox"
                          value="1"
                        />
                        <Label htmlFor={`approve-solo-${number}`}>
                          Approve my own alone: the other founder is away
                        </Label>
                      </div>
                    ) : null}
                    <Button type="submit" variant="outline">
                      Approve v{number}
                    </Button>
                  </ChangeForm>
                )}
                {activateToken === undefined ||
                !servable(version.version) ? null : (
                  <ChangeForm
                    change="activate"
                    hidden={{ version: number, seen }}
                    id={id}
                    token={activateToken}
                  >
                    <Scope id={`activate-scope-${number}`} />
                    <Reason id={`activate-reason-${number}`} />
                    <Button type="submit">Activate v{number}</Button>
                  </ChangeForm>
                )}
              </div>
            );
          })}
          {rollbackToken === undefined ? null : (
            <ChangeForm
              change="rollback"
              hidden={{ seen }}
              id={id}
              token={rollbackToken}
            >
              <h3 className="type-label">Roll back</h3>
              <Field
                hint={
                  seed.class === "safety"
                    ? "seed: the safety class goes back to its seed only."
                    : "seed, or the number of an earlier version that may serve."
                }
                id="rollback-to"
                label="To"
              >
                <Input
                  autoComplete="off"
                  defaultValue="seed"
                  id="rollback-to"
                  name="to"
                  required
                />
              </Field>
              <Scope id="rollback-scope" />
              <Reason id="rollback-reason" />
              <Button type="submit" variant="outline">
                Roll back
              </Button>
            </ChangeForm>
          )}
        </div>
      )}
    </div>
  );
}
