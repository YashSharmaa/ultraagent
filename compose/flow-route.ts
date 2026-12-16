/**
 * Whether the workflow queue route takes requests from outside. It runs whatever it is
 * handed, with no credential, so a deployment where it answers is one anyone can drive.
 * `agent/lib/workflow-world.ts` shuts it, and this is what makes sure that stayed true on a
 * given build and behind a given ingress.
 */
const flowRoutePath = "/.well-known/workflow/v1/flow";

/** Refused, by the app or by whatever sits in front of it. */
const shutStatuses: ReadonlySet<number> = new Set([401, 403, 404, 405, 451]);

export type FlowRouteState = "shut" | "open" | "unreachable";

/**
 * A forged delivery of a run nobody has, which an open route refuses or fails on with no
 * effect. A shut one says nothing at all. A wrong queue name is also an answer: only a route
 * that is listening gets as far as complaining about it.
 */
export async function probeFlowRoute(
  origin: string,
  send: typeof fetch
): Promise<FlowRouteState> {
  try {
    const response = await send(new URL(flowRoutePath, origin), {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-vqs-queue-name": "__wkf_workflow_probe",
        "x-vqs-message-id": "msg_00000000000000000000000000",
        "x-vqs-message-attempt": "1",
      },
      body: JSON.stringify({ runId: "wrun_00000000000000000000000000" }),
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return shutStatuses.has(response.status) ? "shut" : "open";
  } catch {
    return "unreachable";
  }
}
