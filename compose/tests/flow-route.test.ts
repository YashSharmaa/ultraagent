import { describe, expect, it } from "vitest";
import { probeFlowRoute } from "../flow-route";

const answering =
  (status: number): typeof fetch =>
  () =>
    Promise.resolve(new Response(null, { status }));

describe("whether the workflow queue route is shut", () => {
  it.each([401, 403, 404, 405])("reads a %i as shut", async (status) => {
    await expect(
      probeFlowRoute("https://agent.example", answering(status))
    ).resolves.toBe("shut");
  });

  it.each([200, 202, 400, 500, 503])(
    "reads a %i as open: something back there took the request",
    async (status) => {
      await expect(
        probeFlowRoute("https://agent.example", answering(status))
      ).resolves.toBe("open");
    }
  );

  it("does not take no answer for a shut route", async () => {
    await expect(
      probeFlowRoute("https://agent.example", () =>
        Promise.reject(new TypeError("fetch failed"))
      )
    ).resolves.toBe("unreachable");
  });

  it("sends what would get a run going, so an open route shows itself", async () => {
    let seen: Request | undefined;
    await probeFlowRoute("https://agent.example/some/page", (input, init) => {
      seen = new Request(input, init);
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    expect(seen?.method).toBe("POST");
    expect(seen?.url).toBe(
      "https://agent.example/.well-known/workflow/v1/flow"
    );
    expect(seen?.headers.get("x-vqs-queue-name")).toBeTruthy();
    expect(seen?.headers.get("x-vqs-message-id")).toBeTruthy();
    expect(seen?.headers.get("x-vqs-message-attempt")).toBe("1");
  });
});
