import type { Context } from "hono";
import { z } from "zod";
import { type AppService, AWESOME_APP_PRIORITY } from "../app-module/index.js";
import { ErrorCode, HttpError, idSchema } from "../common/index.js";
import { UserRole } from "../generated/prisma/enums.js";
import type { AppHonoEnv } from "../session/index.js";
import type { SessionUser } from "../session/session.schema.js";

export type AppAccess = Readonly<{
  app: Awaited<ReturnType<AppService["requireActiveById"]>>;
  appId: bigint;
  ownerId: bigint;
  user: SessionUser;
  writable: boolean;
}>;

export const resolveAppAccess = async (
  c: Context<AppHonoEnv>,
  appService: AppService,
  previewOnly = false,
  id?: bigint,
): Promise<AppAccess> => {
  const user = c.get("user");
  if (user === undefined) {
    throw new HttpError(ErrorCode.NotLoginError, "User not logged in", 401);
  }
  const parsedAppId = idSchema.safeParse(id ?? c.req.param("appId"));
  if (!parsedAppId.success) {
    throw new HttpError(ErrorCode.ParamsError, "Invalid app id", 400);
  }
  const appId = parsedAppId.data;
  const app = await appService.requireActiveById(appId);
  const ownerId = app.userId;
  const writable = BigInt(user.id) === ownerId || user.userRole === UserRole.ADMIN;
  const access = { app, appId, ownerId, user, writable };
  if (!previewOnly || app.priority !== AWESOME_APP_PRIORITY) requireWritable(access);
  return access;
};

export const requireWritable = (access: AppAccess): void => {
  if (!access.writable) {
    throw new HttpError(ErrorCode.NoAuthError, "Owner or admin access required", 403);
  }
};

export const requireUuid = (value: string): string => {
  if (!z.uuid().safeParse(value).success) {
    throw new HttpError(ErrorCode.ParamsError, "Invalid resource id", 400);
  }
  return value;
};
