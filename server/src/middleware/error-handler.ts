import type { ErrorHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { createErrorResponse, ErrorCode, HttpError } from "../common/index.js";

export const handleError: ErrorHandler = (error, c) => {
  if (error instanceof HttpError) {
    return c.json(createErrorResponse(error.code, error.message), error.statusCode);
  }

  if (error instanceof HTTPException && error.status >= 400 && error.status < 500) {
    return c.json(createErrorResponse(ErrorCode.ParamsError, "Invalid request"), error.status);
  }

  console.error(error);
  return c.json(createErrorResponse(ErrorCode.SystemError, "Internal server error"), 500);
};

export const handleNotFound: NotFoundHandler = (c) =>
  c.json(createErrorResponse(ErrorCode.NotFoundError, "Route not found"), 404);
