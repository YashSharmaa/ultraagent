/**
 * What an operator sets up on a line once: the name and photo iMessage offers to save, and where
 * its events go. The name is the one place "(AI)" can reach a person's contacts on this channel,
 * so it has to read what the config says. A line that already has a card gets it changed, and
 * nothing else is touched.
 */
import { createLinqClient } from "./wire";

/** The payload version `webhook.ts` reads, which Linq takes as a query on the address. */
export const linqWebhookVersion = "2026-02-03";

/** Every event the channel reads. See `webhook.ts`. */
const linqWebhookEvents = [
  "message.received",
  "message.edited",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "reaction.added",
  "reaction.removed",
  "phone_number.status_updated",
] as const;

export function createLinqOperator(deps: {
  readonly apiKey: string | undefined;
  readonly line: string | undefined;
  readonly fetch: typeof fetch;
}) {
  const client = () =>
    createLinqClient({
      env: { LINQ_API_KEY: deps.apiKey },
      fetch: deps.fetch,
    });
  return {
    line: deps.line,
    /** The name on this line's card, if it has one. */
    async currentName(line: string) {
      const found = await client().contactCard.retrieve({ phone_number: line });
      const [card] = found.contact_cards;
      return card
        ? [card.first_name, card.last_name].filter(Boolean).join(" ")
        : undefined;
    },
    /**
     * Each address can be used once per account, so one that is there already stays, and only a
     * new one comes with its signing secret, which Linq shows once.
     */
    async registerWebhook(url: string, line: string) {
      const { subscriptions } = await client().webhookSubscriptions.list();
      const existing = subscriptions.find(
        (subscription) => subscription.target_url === url
      );
      if (existing) {
        await client().webhookSubscriptions.update(existing.id, {
          phone_numbers: [line],
          subscribed_events: [...linqWebhookEvents],
        });
        return { signingSecret: undefined };
      }
      const created = await client().webhookSubscriptions.create({
        target_url: url,
        phone_numbers: [line],
        subscribed_events: [...linqWebhookEvents],
      });
      return { signingSecret: created.signing_secret };
    },
    async setName(line: string, name: string, exists: boolean) {
      if (exists) {
        await client().contactCard.update({
          phone_number: line,
          first_name: name,
        });
        return;
      }
      await client().contactCard.create({
        phone_number: line,
        first_name: name,
      });
    },
  };
}
