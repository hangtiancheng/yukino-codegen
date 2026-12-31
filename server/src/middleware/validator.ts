import { zValidator as validate } from "@hono/zod-validator";
import type { z } from "zod";
import { createErrorResponse, ErrorCode } from "../common/index.js";

// Keep validation errors in the API envelope without reflecting credentials or model input.
export const zValidator = <Target extends "json" | "query" | "param", Schema extends z.ZodType>(
  target: Target,
  schema: Schema,
) =>
  validate(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(createErrorResponse(ErrorCode.ParamsError, "Invalid request parameters"), 400);
    }
  });
