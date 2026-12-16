/**
 * One fake for the telephony providers' documented APIs: it records each request as the vendor
 * would read it (method, path, auth, form or JSON) and answers with the vendor's own shape.
 */
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";

export interface SeenRequest {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | null;
  readonly form?: URLSearchParams;
  readonly json?: JsonObject;
}

export function fakeTelephony(answer: (seen: SeenRequest) => Response) {
  const seen: SeenRequest[] = [];
  const fakeFetch: typeof fetch = async (address, init) => {
    const request = new Request(address, init);
    const type = request.headers.get("content-type") ?? "";
    const text = await request.text();
    const base = {
      method: request.method,
      url: new URL(request.url),
      authorization: request.headers.get("authorization"),
    };
    let one: SeenRequest = base;
    if (type.includes("x-www-form-urlencoded")) {
      one = { ...base, form: new URLSearchParams(text) };
    } else if (type.includes("json") && text !== "") {
      one = { ...base, json: jsonObjectSchema.parse(JSON.parse(text)) };
    }
    seen.push(one);
    return answer(one);
  };
  const deps = (env: Record<string, string>): AdapterDeps => ({
    env,
    fetch: fakeFetch,
    now: () => 1_763_000_000_000,
    routeFor: () => ({ model: "unused" }),
  });
  const ctl: Ctl = { market: "us", signal: new AbortController().signal };
  return { seen, deps, ctl };
}
