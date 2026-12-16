/**
 * The way an operator's script reaches Linq's account calls. They are not a port: nothing on a
 * person's turn needs them, and this is what puts the "(AI)" on the name a phone shows.
 */
import {
  createLinqOperator,
  linqWebhookVersion,
} from "@adapters/channel/linq-imessage/operator";

export { linqWebhookVersion };

export function linqOperator(input: {
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
}) {
  return createLinqOperator({
    apiKey: input.readEnv("LINQ_API_KEY"),
    line: input.readEnv("LINQ_PHONE_NUMBER"),
    fetch: input.fetch,
  });
}
