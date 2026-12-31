import { Hono } from "hono";
import {
  type AppAdminUpdateRequest,
  type AppService,
  appAdminUpdateSchema,
  appIdBodySchema,
  appIdQuerySchema,
  appPageQuerySchema,
} from "../app-module/index.js";
import { createSuccessResponse } from "../common/index.js";
import { zValidator } from "../middleware/validator.js";
import { type AppHonoEnv, requireAdmin } from "../session/index.js";

export type AppAdminRoutesDeps = Readonly<{
  appService: AppService;
  onDelete?: (appId: bigint, ownerId: bigint) => Promise<void>;
}>;

export const createAppAdminRoutes = ({ appService, onDelete }: AppAdminRoutesDeps) =>
  new Hono<AppHonoEnv>()
    .post("/delete", requireAdmin, zValidator("json", appIdBodySchema), async (c) => {
      const { id } = c.req.valid("json");
      const ownerId = await appService.adminDeleteApp(id);
      await onDelete?.(id, ownerId);
      return c.json(createSuccessResponse(true));
    })
    .post("/update", requireAdmin, zValidator("json", appAdminUpdateSchema), async (c) => {
      const body: AppAdminUpdateRequest = c.req.valid("json");
      const ok = await appService.adminUpdateApp(body);
      return c.json(createSuccessResponse(ok));
    })
    .post("/list/page/vo", requireAdmin, zValidator("json", appPageQuerySchema), async (c) => {
      const result = await appService.adminListAppVoByPage(c.req.valid("json"));
      return c.json(createSuccessResponse(result));
    })
    .get("/get/vo", requireAdmin, zValidator("query", appIdQuerySchema), async (c) => {
      const vo = await appService.getAppVoById(c.req.valid("query").id);
      return c.json(createSuccessResponse(vo));
    });

export type AppAdminRoutes = ReturnType<typeof createAppAdminRoutes>;
