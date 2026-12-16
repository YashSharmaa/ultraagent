/**
 * The code machine's image, pinned by digest, in one place for the code agent's machine and every
 * recipe run (decisions HX40, HX50 and HX80), so both run the same bytes.
 *
 * It is the image HX-C built and checked, as `deploy/sandbox-image/image.lock.json` records it for
 * `linux/arm64`: code here cannot read `deploy/`, so the id is copied, and
 * `tests/agent/compute/template.test.ts` holds it equal to the lock's. A runner never pulls an image,
 * so one that does not hold this id refuses it, and the job says it could not start. A runner that
 * holds another build of the same inputs (an `amd64` droplet's) is named by `COMPUTE_TEMPLATE`,
 * read when a machine starts and never at build (`docs/architecture.md` section 11).
 */
import { isPinnedTemplate } from "@core/ports/compute";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

/** The `linux/arm64` build (HX-C, rebuilt in the workspace round two, for wave 9's bank skill, XI6, for image-size 2.0.3, FC12, for BG-4's table checks and datakit's Dr/Cr, FG1 to FG4 and B4X, for the Office helpers at anthropics/skills 1780c5e, SBX1 to SBX4, and for the files-and-media round's wheels, emoji font and skills, MFI11, and its verifier's fixes to the media tool, the picture label and the translate script, MY3 to MY5, and for people messaging's reaction GIFs made with no vendor, PXG1 to PXG3 and PXI16, and for the sound round's mix in made videos and narrations, SNB4 to SNB6, each sound levelled under the voice, SNY1, and from our own copy of FFmpeg after the pinned release left FFmpeg-Builds and the image was pruned, HX211, on FFmpeg n9.1-7, a build with no libzvbi, HX212), by its image id. */
export const builtCodeMachineTemplate =
  "sha256:3c16be5cb19312610652ee78ab56edcc75c29379bd75125b61228a8ea64f82d5";

/**
 * The image a machine starts from now: `COMPUTE_TEMPLATE` where it is set, or the build above.
 * One that is set but not pinned by digest is refused, never run as a tag.
 */
export function codeMachineTemplate() {
  const named = readEnvironmentVariable("COMPUTE_TEMPLATE");
  if (named === undefined) return builtCodeMachineTemplate;
  if (!isPinnedTemplate(named)) {
    throw new Error(
      "COMPUTE_TEMPLATE has to name an image pinned by digest: registry/repo@sha256:<64 hex>, or sha256:<64 hex>."
    );
  }
  return named;
}
