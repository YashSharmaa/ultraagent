/**
 * A test job's words as `createTask` takes them since registry batch 7b (decision PRG238): what
 * they asked as their words, what it is told and each part as a model's, each framed of its kind as
 * the code that starts a job frames them, and the deployed seeds' view its row's text is worded
 * from. A test that resets its modules takes these from the same modules as the store it calls, so
 * it imports this module after its reset: framed words are known by their own module's fields.
 */
import {
  framedFromModel,
  framedFromPerson,
} from "@core/control-plane/registry/framed";
import { seedPrompts } from "./prompts";

export function jobWords(input: {
  readonly request: string;
  readonly assignment: string;
  readonly parts?: readonly string[] | undefined;
}) {
  return {
    asked: [{ framed: framedFromPerson(input.request), read: "test" }] as const,
    told: [
      { framed: framedFromModel(input.assignment), read: "test" },
    ] as const,
    parts: input.parts?.map(
      (part) => [{ framed: framedFromModel(part), read: "test" }] as const
    ),
    prompts: seedPrompts,
  };
}
