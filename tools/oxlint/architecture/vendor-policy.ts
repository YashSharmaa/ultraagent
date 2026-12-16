/**
 * Package policy for the layer law in docs/architecture.md section 2.
 *
 * A vendor package may be imported from `adapters/<port>/<vendor>/` only. Core
 * goes further: it may import nothing outside the allow list below, so a vendor
 * missing from the deny list is still caught there.
 */

const vendorPackages: ReadonlySet<string> = new Set([
  "ai",
  "baileys",
  "better-auth",
  "chat",
  "cohere-ai",
  "docx",
  "drizzle-kit",
  "drizzle-orm",
  "eve",
  "evlog",
  "exa-js",
  "fast-xml-parser",
  "fast-xml-validator",
  "fflate",
  "grammy",
  "groq-sdk",
  "heic-convert",
  "next",
  "node-telegram-bot-api",
  "openai",
  "pdfkit",
  "pg",
  "playwright",
  "playwright-core",
  "pptxgenjs",
  "puppeteer",
  "puppeteer-core",
  "resend",
  "sharp",
  "stripe",
  "telegraf",
  "twilio",
  "unpdf",
  "whatsapp-web.js",
]);

const vendorScopes: ReadonlySet<string> = new Set([
  "@ai-sdk",
  "@anthropic-ai",
  "@aws-sdk",
  "@azure",
  "@better-auth",
  "@chat-adapter",
  "@deepgram",
  "@electric-sql",
  "@google",
  "@google-cloud",
  "@googleapis",
  "@linqapp",
  "@mistralai",
  "@neondatabase",
  "@onkernel",
  "@opentelemetry",
  "@stripe",
  "@vercel",
  "@whiskeysockets",
]);

/** Pure, dependency-free packages that core is allowed to import. */
const coreAllowedPackages: ReadonlySet<string> = new Set([
  "libphonenumber-js",
  "zod",
]);

/**
 * What the composition root may import from outside the repository. It wires, it does not
 * call. `undici` is Node's own HTTP client, and only `compose/egress.ts` uses it, to say how
 * long the process's connections stay open.
 */
const composeAllowedPackages: ReadonlySet<string> = new Set(["undici", "zod"]);

/**
 * Vendor SDKs an agent file may not name, because each belongs behind a port. Eve, the
 * database and the rest of the framework are not on this list: the agent layer is built
 * on those.
 */
const agentForbiddenScopes: ReadonlySet<string> = new Set([
  "@ai-sdk",
  "@anthropic-ai",
  "@aws-sdk",
  "@azure",
  "@deepgram",
  "@google",
  "@google-cloud",
  "@googleapis",
  "@linqapp",
  "@mistralai",
  "@onkernel",
  "@stripe",
  "@vercel",
]);

/** Node's own way out of the process, under both of its spellings. */
const networkModules = ["dgram", "dns", "http", "http2", "https", "net", "tls"];

const agentForbiddenPackages: ReadonlySet<string> = new Set([
  ...networkModules,
  ...networkModules.map((name) => `node:${name}`),
  "ai",
  "axios",
  "cohere-ai",
  "exa-js",
  "got",
  "grammy",
  "groq-sdk",
  "ky",
  "node-fetch",
  "node-telegram-bot-api",
  "openai",
  "playwright",
  "playwright-core",
  "puppeteer",
  "puppeteer-core",
  "resend",
  "stripe",
  "telegraf",
  "twilio",
  "undici",
  "whatsapp-web.js",
  "ws",
]);

/**
 * Agent files that still call a vendor SDK directly, from before the ports. This list
 * may only shrink: each entry goes when its integration moves behind `compose/`, and a
 * new file gets no entry.
 */
const agentVendorLegacyPaths: readonly string[] = [
  "agent/lib/link-auth.ts",
  // Calls this deployment's own route, with Vercel's OIDC token when it is on Vercel.
  "agent/lib/schedules/request.ts",
  // The browser itself is behind `BrowserPort` now. These two are what is left: Link's own
  // client, and deleting what a person left with the older hosted browser and blob store.
  "agent/subagents/browser-agent/tools/fill_from_link.ts",
  "agent/subagents/browser-agent/lib/vendor-erasure.ts",
  // Vault autofill speaks the debugging protocol to the endpoint the port hands it, and belongs
  // inside the adapter as a port method.
  "agent/subagents/browser-agent/lib/autofill/native.ts",
];

export function agentMayNameVendor(relativePath: string) {
  const portable = relativePath.split("\\").join("/");
  return agentVendorLegacyPaths.some((legacy) => portable.startsWith(legacy));
}

export function isAgentForbiddenPackage(source: string) {
  // The framework is the agent layer's own. Its model routes are a vendor by another name.
  if (source === "eve/models" || source.startsWith("eve/models/")) return true;
  const name = packageNameOf(source);
  if (agentForbiddenPackages.has(name)) return true;
  const [scope] = name.split("/");
  return scope !== undefined && agentForbiddenScopes.has(scope);
}

export function isComposeAllowedPackage(source: string) {
  return (
    source.startsWith("node:") ||
    composeAllowedPackages.has(packageNameOf(source))
  );
}

/** Test tooling that a test file inside core or config may use. */
const testOnlyPackages: ReadonlySet<string> = new Set(["vitest"]);

/** Return the installable package name of a bare import specifier. */
export function packageNameOf(source: string) {
  const [first, second] = source.split("/");
  if (source.startsWith("@") && second) return `${first ?? ""}/${second}`;
  return first ?? source;
}

export function isVendorPackage(source: string) {
  const name = packageNameOf(source);
  if (vendorPackages.has(name)) return true;
  const [scope] = name.split("/");
  return scope !== undefined && vendorScopes.has(scope);
}

export function isCoreAllowedPackage(source: string) {
  return coreAllowedPackages.has(packageNameOf(source));
}

export function isTestOnlyPackage(source: string) {
  return (
    source.startsWith("node:") || testOnlyPackages.has(packageNameOf(source))
  );
}
