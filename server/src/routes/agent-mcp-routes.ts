import type { Hono } from "hono";
import {
  mcpServerCreateSchema,
  mcpServerUpdateSchema,
  type RuntimeManager,
  testMcpConnection,
  toMcpCreateData,
  toMcpUpdateData,
  toMcpVo,
  toYukinoMcpConfig,
} from "../agent-runtime/index.js";

import type { AppService } from "../app-module/index.js";
import { createSuccessResponse, ErrorCode, HttpError } from "../common/index.js";
import { zValidator } from "../middleware/validator.js";
import type { AppHonoEnv } from "../session/index.js";
import { requireUuid, requireWritable, resolveAppAccess } from "./agent-shared.js";

export type AgentMcpRoutesDeps = Readonly<{
  manager: RuntimeManager;
  appService: AppService;
}>;

export const registerAgentMcpRoutes = (
  router: Hono<AppHonoEnv>,
  deps: AgentMcpRoutesDeps,
): void => {
  const { appService, manager } = deps;

  router
    .get("/:appId/agent/mcp", async (c) => {
      const access = await resolveAppAccess(c, appService);
      requireWritable(access);
      const workspace = await manager.stores.workspaces.getOrCreate(access.ownerId, access.appId);
      const rows = await manager.stores.mcp.listByWorkspace(workspace.id);
      return c.json(createSuccessResponse(rows.map(toMcpVo)));
    })
    .post("/:appId/agent/mcp", zValidator("json", mcpServerCreateSchema), async (c) => {
      const access = await resolveAppAccess(c, appService);
      requireWritable(access);
      const workspace = await manager.stores.workspaces.getOrCreate(access.ownerId, access.appId);
      const created = await manager.stores.mcp.create(
        toMcpCreateData(workspace.id, c.req.valid("json")),
      );
      await manager.invalidate(access.ownerId, access.appId);
      return c.json(createSuccessResponse(toMcpVo(created)));
    })
    .patch("/:appId/agent/mcp/:mcpId", zValidator("json", mcpServerUpdateSchema), async (c) => {
      const access = await resolveAppAccess(c, appService);
      requireWritable(access);
      const mcpId = requireUuid(c.req.param("mcpId"));
      const current = await requireOwnedMcp(manager, access.ownerId, access.appId, mcpId);
      const patch = toMcpUpdateData(c.req.valid("json"));
      if (!toYukinoMcpConfig(Object.assign({}, current, patch)))
        throw new HttpError(ErrorCode.ParamsError, "Invalid MCP endpoint", 400);
      const updated = await manager.stores.mcp.update(mcpId, patch);
      await manager.invalidate(access.ownerId, access.appId);
      return c.json(createSuccessResponse(toMcpVo(updated)));
    })
    .delete("/:appId/agent/mcp/:mcpId", async (c) => {
      const access = await resolveAppAccess(c, appService);
      requireWritable(access);
      const mcpId = requireUuid(c.req.param("mcpId"));
      await requireOwnedMcp(manager, access.ownerId, access.appId, mcpId);
      await manager.stores.mcp.remove(mcpId);
      await manager.invalidate(access.ownerId, access.appId);
      return c.json(createSuccessResponse(true));
    })
    .post("/:appId/agent/mcp/:mcpId/test", async (c) => {
      const access = await resolveAppAccess(c, appService);
      requireWritable(access);
      const mcpId = requireUuid(c.req.param("mcpId"));
      const row = await requireOwnedMcp(manager, access.ownerId, access.appId, mcpId);
      const result = await testMcpConnection(toYukinoMcpConfig(row));
      await manager.stores.mcp.updateStatus(
        mcpId,
        result.connected ? "CONNECTED" : "ERROR",
        result.error ?? null,
      );
      return c.json(createSuccessResponse(result));
    });
};

const requireOwnedMcp = async (
  manager: RuntimeManager,
  ownerId: bigint,
  appId: bigint,
  mcpId: string,
) => {
  const workspace = await manager.stores.workspaces.getOrCreate(ownerId, appId);
  const row = await manager.stores.mcp.findById(mcpId);
  if (row === null || row.workspaceId !== workspace.id) {
    throw new HttpError(ErrorCode.NotFoundError, "MCP server not found", 404);
  }
  return row;
};
