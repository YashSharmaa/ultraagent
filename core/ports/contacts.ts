import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

/** A contact the person keeps themselves, so an address here is one of their own records. */
export interface ContactMatch {
  readonly name: string | undefined;
  readonly emails: readonly string[];
  readonly phones: readonly string[];
}

/** A contact as a whole listing gives it (OWN2): its id, names, addresses and organisation, no number. */
export interface ContactListed {
  readonly id: string;
  readonly name: string | undefined;
  readonly emails: readonly string[];
  readonly organization: string | undefined;
}

export interface ContactsPort {
  search(
    query: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly pageSize: number;
    },
    ctl: Ctl
  ): Promise<readonly ContactMatch[]>;
  /**
   * Every contact they keep, a page at a time, with no search word (decision OWN2): what a count
   * over all of them reads, such as everyone at a bank. `next` is the following page's token, where
   * the contacts say there is one. A contacts service with no such listing has none.
   */
  list?(
    request: {
      readonly access: ConnectorAccess;
      readonly pageSize: number;
      readonly pageToken?: string | undefined;
    },
    ctl: Ctl
  ): Promise<{
    readonly contacts: readonly ContactListed[];
    readonly next?: string | undefined;
  }>;
}
