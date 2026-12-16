/**
 * For a script that runs the CLI between requests. A blocking call to it stops this process
 * hearing that a server closed an idle socket, so the next request can go out on that socket and
 * read a reset. Nothing reached the server then, so it goes again, once. A server that really
 * resets every request still fails on the second.
 */
import { z } from "zod";

export async function send(url: string, init?: RequestInit) {
  await new Promise((resolve) => {
    setTimeout(resolve, 25);
  });
  try {
    return await fetch(url, init);
  } catch (error) {
    const { cause } = z
      .object({ cause: z.object({ code: z.string() }).optional() })
      .parse(error);
    if (cause?.code !== "ECONNRESET") throw error;
    return fetch(url, init);
  }
}
