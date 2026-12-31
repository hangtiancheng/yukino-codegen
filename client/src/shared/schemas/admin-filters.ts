import { z } from "zod";
import { appIdSchema, userIdSchema } from "./branded-ids";
import { chatMessageTypeSchema } from "./chat-history";
import { paginationQuerySchema } from "./pagination";
import { isoTimestampSchema } from "./primitives";
import { userRoleSchema } from "./user-role";

export const userQueryRequestSchema = paginationQuerySchema.extend({
  id: userIdSchema.optional(),
  username: z.string().min(1).max(256).optional(),
  userAccount: z.string().min(1).max(256).optional(),
  userProfile: z.string().min(1).max(512).optional(),
  userRole: userRoleSchema.optional(),
});

export const appQueryRequestSchema = paginationQuerySchema.extend({
  id: appIdSchema.optional(),
  appName: z.string().min(1).max(256).optional(),
  initPrompt: z.string().min(1).max(4096).optional(),
  userId: userIdSchema.optional(),
  priority: z.number().int().nonnegative().max(99).optional(),
});

export const chatHistoryQueryRequestSchema = paginationQuerySchema.extend({
  appId: appIdSchema.optional(),
  userId: userIdSchema.optional(),
  message: z.string().min(1).max(20000).optional(),
  messageType: chatMessageTypeSchema.optional(),
  lastCreateTime: isoTimestampSchema.optional(),
});

export type UserQueryRequest = z.infer<typeof userQueryRequestSchema>;
export type AppQueryRequest = z.infer<typeof appQueryRequestSchema>;
export type ChatHistoryQueryRequest = z.infer<
  typeof chatHistoryQueryRequestSchema
>;
