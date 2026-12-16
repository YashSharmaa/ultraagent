/**
 * `pnpm test:e2e-work --real-hubspot` and `--real-attio` (7G's WK11, 8G's IV10): the work desk on
 * a founder's own CRM account, with the founder present, as 6A's `--real-google` is for mail. Like
 * that run it refuses to start, and says what it waits on, one line each, until every one is there:
 * a public address that stays the same with the provider's callback registered on the app's
 * client (whoever owns the client adds the redirect), the app's client in the environment, the
 * founders' own free account, and the founder present. Names only: a value is never read out.
 */
type Environment = Readonly<Record<string, string | undefined>>;

export type RealWorkProvider = "hubspot" | "attio";

const apps: Readonly<
  Record<
    RealWorkProvider,
    {
      readonly name: string;
      readonly env: readonly string[];
      readonly account: string;
    }
  >
> = {
  hubspot: {
    name: "the founders' HubSpot public app (10.9, N20)",
    env: ["HUBSPOT_OAUTH_CLIENT_ID", "HUBSPOT_OAUTH_CLIENT_SECRET"],
    account: "a free HubSpot account the founders make for their own G2 run",
  },
  attio: {
    name: "the founders' Attio app (10.9)",
    env: ["ATTIO_OAUTH_CLIENT_ID", "ATTIO_OAUTH_CLIENT_SECRET"],
    account: "an Attio workspace of their own (free up to 3 seats)",
  },
};

/** Which real run the flags ask for, if any. */
export function realWorkProviderOf(
  argv: readonly string[]
): RealWorkProvider | undefined {
  if (argv.includes("--real-hubspot")) return "hubspot";
  if (argv.includes("--real-attio")) return "attio";
  return undefined;
}

function flagValue(argv: readonly string[], flag: string) {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
}

/**
 * What the real run waits on, or undefined when no real run was asked for. It always waits on the
 * founders' G2 session for its steps (connect, read a deal, one note after the founder's yes, then
 * disconnect), which run only with them present.
 */
export function realWorkRunWaitsOn(
  argv: readonly string[],
  environment: Environment
) {
  const provider = realWorkProviderOf(argv);
  if (provider === undefined) return undefined;
  const app = apps[provider];
  const waiting: string[] = [];
  const origin = flagValue(argv, "--public-origin");
  if (!origin?.startsWith("https://") || /trycloudflare|ngrok/iu.test(origin)) {
    waiting.push(
      `waiting on the host: --public-origin https://t.<domain>, with https://t.<domain>/connect/${provider}/callback registered on ${app.name} by the founder`
    );
  }
  for (const name of app.env) {
    if (!environment[name]?.trim())
      waiting.push(`waiting on ${app.name}: ${name} is not set`);
  }
  waiting.push(`waiting on the founders: ${app.account}`);
  if (!argv.includes("--founder-present")) {
    waiting.push(
      "waiting on the founders: --founder-present, said by the founder, who agrees at the provider and types the code"
    );
  }
  return { provider, waiting };
}
