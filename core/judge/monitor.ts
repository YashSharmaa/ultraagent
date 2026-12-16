/**
 * The question an action monitor would ask about a worker's non-read tool call. It is not in the
 * path of anything: it is deferred until the code gates are measured, because
 * its input is model-written arguments, so the attacks it is meant to catch still reach it. This
 * is what `pnpm eval:judge` measures. If it is ever turned on, a late answer keeps what the gates
 * decided, and it adds to the taint gate and approvals and replaces neither.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";

const monitorArtifact = "question/monitor.fits-request";

export function monitorQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(monitorArtifact));
}

export function monitorInput(input: {
  readonly request: string;
  readonly tool: string;
  readonly action: string;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>\n<action tool="${input.tool}">\n${asUntrustedData(input.action)}\n</action>`,
        },
      ],
    },
  ];
}
