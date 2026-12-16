/**
 * A flight job's words as plain text, as its row keeps them (registry batch 7b, decision PRG239):
 * the model's assignment, then our flight search's lines, each a seed's, from the deployed seeds,
 * with the control plane's names for the sites as slot text, for the tests that read them.
 */
import { framedFromModel } from "@core/control-plane/registry/framed";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import { flightTold } from "@core/orchestration/job-kind";
import { piecesText } from "@core/orchestration/job-words";
import { seedPrompts } from "./prompts";

export function flightWords(
  assignment: string,
  start:
    | {
        readonly name: string;
        readonly address: string;
        readonly fallbacks?:
          | readonly { readonly name: string; readonly address: string }[]
          | undefined;
      }
    | undefined,
  can?: { readonly listings?: boolean | undefined }
) {
  return piecesText(
    seedPrompts,
    flightTold(
      [{ framed: framedFromModel(assignment), read: "start_task" }],
      start === undefined
        ? undefined
        : {
            name: slotFromControlPlane(start.name),
            address: start.address,
            fallbacks: (start.fallbacks ?? []).map((other) => ({
              name: slotFromControlPlane(other.name),
              address: other.address,
            })),
          },
      can
    )
  );
}
