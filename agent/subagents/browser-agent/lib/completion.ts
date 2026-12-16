import { z } from "zod";
import { browserImageArtifactReferenceSchema } from "@shared/browser/artifact";

export const maximumWorkerCompletionImages = 4;

export const taskCompletionSchema = z.object({
  images: z
    .array(browserImageArtifactReferenceSchema)
    .max(maximumWorkerCompletionImages),
  status: z.enum(["success", "failure"]),
  message: z.string().trim().min(1),
  /**
   * The `evidence_id` of each page the result rests on, the page where it stopped first, so the
   * worker that sent it can cite what the browser saw (audit of wave 3c, VA5). Never shown to them.
   */
  evidence: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
});

const historicalTaskCompletionSchema = taskCompletionSchema.omit({
  images: true,
});

export const taskCompletionOutputSchema = z.preprocess(
  (input) => {
    const text = z.string().safeParse(input);
    if (!text.success) return input;
    try {
      const parsed = z.json().safeParse(JSON.parse(text.data));
      return parsed.success ? parsed.data : input;
    } catch {
      return input;
    }
  },
  z.union([
    taskCompletionSchema,
    historicalTaskCompletionSchema.transform((value) => ({
      ...value,
      images: [],
    })),
  ])
);
