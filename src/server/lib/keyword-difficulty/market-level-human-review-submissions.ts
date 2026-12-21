/**
 * Human review submission schemas and validation for Market-Level KD.
 * Requires human-only/no-AI/no-external-KD attestations; rejects invalid data.
 */
import { z } from "zod";
import { isValidIsoTimestamp } from "./market-level-dataset-tooling";

export const ordinalRatingSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

const marketReviewResponseSchema = z.discriminatedUnion("abstained", [
  z.strictObject({
    anonymousCaseId: z.string().trim().min(1),
    abstained: z.literal(false),
    ordinalRating: ordinalRatingSchema,
    evidenceSufficient: z.literal(true),
    reviewerConfidence: z.number().int().min(1).max(5),
    rationale: z.string().optional(),
    abstentionReason: z.string().trim().optional(),
  }),
  z.strictObject({
    anonymousCaseId: z.string().trim().min(1),
    abstained: z.literal(true),
    ordinalRating: z.null(),
    evidenceSufficient: z.boolean().nullable().optional(),
    reviewerConfidence: z.number().int().min(1).max(5),
    rationale: z.string().optional(),
    abstentionReason: z.string().trim().min(1),
  }),
]);

export const marketHumanReviewSubmissionSchema = z
  .strictObject({
    protocolVersion: z.literal("market-level-human-review-v1").optional(),
    reviewerId: z.string().trim().min(1),
    workbookSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    submittedAt: z
      .string()
      .trim()
      .min(1)
      .refine(isValidIsoTimestamp, "invalid_iso_timestamp"),
    humanOnlyAttestation: z.literal(true),
    noAiAssistanceAttestation: z.literal(true),
    noExternalKdLookupAttestation: z.literal(true),
    aiGenerated: z.literal(false),
    responses: z.array(marketReviewResponseSchema).optional(),
    cases: z.array(marketReviewResponseSchema).optional(),
  })
  .refine(
    (submission) => Boolean(submission.responses) !== Boolean(submission.cases),
    "exactly one of responses or cases is required",
  );

export type MarketHumanReviewSubmission = z.output<
  typeof marketHumanReviewSubmissionSchema
>;

export type SubmissionResponse = z.output<typeof marketReviewResponseSchema>;

export function submissionResponses(
  submission: MarketHumanReviewSubmission,
): SubmissionResponse[] {
  return submission.responses ?? submission.cases ?? [];
}
