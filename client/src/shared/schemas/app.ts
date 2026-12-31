import { z } from "zod";
import { appIdSchema, userIdSchema } from "./branded-ids";
import { isoTimestampSchema, nonNegativeIntSchema } from "./primitives";
import { userVoSchema } from "./user";

const appCoverValueSchema = z.string().url().nullable();

const appVoBaseSchema = z.object({
  id: appIdSchema,
  appName: z.string().min(1),
  initPrompt: z.string().min(1),
  priority: nonNegativeIntSchema.max(99).optional(),
  userId: userIdSchema,
  createTime: isoTimestampSchema.optional(),
  updateTime: isoTimestampSchema.optional(),
  user: userVoSchema.optional(),
});

export const appVoSchema = appVoBaseSchema.extend({
  appCover: appCoverValueSchema.optional(),
});

export type AppVo = z.infer<typeof appVoSchema>;

export const MAX_PROMPT_LENGTH = 4096;
export const appAddRequestSchema = z.object({
  initPrompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH),
});

export const appUpdateRequestSchema = z.object({
  id: appIdSchema,
  appName: z.string().min(1).max(256).optional(),
});

export const appAdminUpdateRequestSchema = z.object({
  id: appIdSchema,
  appName: z.string().min(1).max(256).optional(),
  appCover: z
    .url({ protocol: /^https?$/u })
    .max(512)
    .nullable()
    .optional(),
  priority: nonNegativeIntSchema.max(99).optional(),
});

export const appDeleteRequestSchema = z.object({
  id: appIdSchema,
});

export type AppAddRequest = z.infer<typeof appAddRequestSchema>;
export type AppUpdateRequest = z.infer<typeof appUpdateRequestSchema>;
export type AppAdminUpdateRequest = z.infer<typeof appAdminUpdateRequestSchema>;
export type AppDeleteRequest = z.infer<typeof appDeleteRequestSchema>;
