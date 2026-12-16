/**
 * A `Response` that behaves, for a form, like the one a built server's host puts on `globalThis`:
 * Nitro's polyfill (srvx's `FastResponse`, since Eve 1.0.0-rc.3) names no content type, and so no
 * boundary, until the body has been read. Anything else it makes is the platform's own. Stub it in
 * with `vi.stubGlobal("Response", LazyFormResponse)` to prove a form goes out the way it would
 * from a built server (decision HX13).
 */
const NativeResponse = globalThis.Response;

/** The same response, with its type kept back until its body has been read. */
function typeOnlyOnceRead(response: Response) {
  const { headers } = response;
  const arrayBuffer = response.arrayBuffer.bind(response);
  let read = false;
  Object.defineProperties(response, {
    headers: {
      get: () => {
        if (read) return headers;
        const shown = new Headers(headers);
        shown.delete("content-type");
        return shown;
      },
    },
    arrayBuffer: {
      value: async () => {
        const bytes = await arrayBuffer();
        read = true;
        return bytes;
      },
    },
  });
  return response;
}

export const LazyFormResponse: typeof Response = new Proxy(NativeResponse, {
  construct(target, args: ConstructorParameters<typeof Response>) {
    const response = new target(...args);
    return args[0] instanceof FormData ? typeOnlyOnceRead(response) : response;
  },
});
