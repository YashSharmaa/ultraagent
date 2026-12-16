/**
 * LinkedIn through its own official API (8G; GAP-91, W-38), and nothing else of LinkedIn: a post in
 * their name, in exactly the words they approved, after one yes that shows those words. Messages,
 * invitations and profile views are read from LinkedIn's own notification mail (`linkedin-mail`,
 * 7G); nothing here opens a LinkedIn page, reads anyone's profile, or sends a message or an
 * invitation. N21 is not confirmed, so `linkedinConnector` is off at every status, the founders'
 * included, and this tool is offered nowhere until they confirm it.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { socialVisibilities } from "@core/ports/social";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { registeredTool } from "@agent/lib/registry/define";

const postSchema = z.object({
  text: z.string().trim().min(1).max(3000),
  visibility: z.enum(socialVisibilities).default("public"),
});

type PostInput = z.infer<typeof postSchema>;

export const linkedinPost = registeredTool("tool/linkedin-post", {
  availableInSubagents: false,
  inputSchema: postSchema,
  approval: slotApproval<PostInput>("linkedin-post", {
    always: true,
    ask: (input, notes) =>
      [
        notes,
        `Okay to post this on your LinkedIn${input.visibility === "connections" ? ", for your connections only" : ""}?\n\n${input.text}`,
      ]
        .filter((part) => part !== "")
        .join("\n\n"),
  }),
  async execute(input, ctx) {
    const posted = await withConnectedAccount(
      ctx,
      "linkedin",
      "social",
      "social.post",
      (stack, access, ctl) =>
        stack.social.post(
          { access, text: input.text, visibility: input.visibility },
          ctl
        )
    );
    return {
      posted: true,
      link: posted.url,
      note: "Say it's posted in a few words, with its link.",
    };
  },
});

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["linkedin"], {
    interactive: { "linkedin-post": linkedinPost },
  })
);
