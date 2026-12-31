# API contract and maintenance guide

Run commands from the workspace root. Read the [setup guide](README.md), [server guide](server/README.md) and [client guide](client/README.md) before changing a boundary. Generate Prisma with `pnpm prisma:generate` after schema changes. Keep the client validators and [WebSocket protocol](server/src/agent-runtime/protocol.ts) in sync. Run `pnpm check` and use a dedicated migrated database for `pnpm test:integration`.

## Transport and access

The paths below are relative to the API mount. The server mounts `/${BASE_URL}` with a default of `/api`. Vite proxies the browser's default `/api` to port 3000, including WebSocket upgrades. An alternate mount must match the browser base, reverse proxy and cookie path.

JSON business responses include a numeric `code`, a `message` and an optional `data` field. Success is code 0. ZIP downloads, operational endpoints and upgraded connections have separate formats. IDs and replay cursors cross the wire as decimal strings. Entity IDs are positive and cursor zero starts replay. Session, hook and MCP IDs are UUIDs. Page numbers start at 1 and page sizes range from 1 to 20. Roles on the wire are `USER` and `ADMIN`.

- **Public** includes anonymous callers. Restrict management URLs to operators at the proxy.
- **Login** requires an active account and a session cookie.
- **Workspace** allows the owner or an administrator. **Featured** extends read access to any signed-in user for apps with priority 99. Featured viewers receive no logs, history or agent access.
- Workspace owners and administrators can configure MCP, skills, memory, hooks and shell access. Shell access defaults to off. Isolate workers for untrusted users because hooks and local MCP servers can run commands independently of the Bash tool.

## Registered routes

The [contract test](server/tests/route-contract.test.ts) compares this inventory with the mounted Hono routes. Each section links to the handler. The UI uses a subset of the available endpoints.

### [health](server/src/routes/health.ts)

| Method and path | Access |
| --- | --- |
| `GET /health` | Public |

### [management-routes](server/src/routes/management-routes.ts)

| Method and path | Access |
| --- | --- |
| `GET /management/prometheus` | Public |
| `GET /management/health` | Public |
| `GET /management/info` | Public |

### [user-routes](server/src/routes/user-routes.ts)

| Method and path | Access |
| --- | --- |
| `POST /user/register` | Public |
| `POST /user/login` | Public |
| `POST /user/logout` | Login |
| `GET /user/get/login` | Login |
| `GET /user/get` | Admin |
| `GET /user/get/vo` | Admin |
| `POST /user/add` | Admin |
| `POST /user/update` | Admin |
| `POST /user/delete` | Admin |
| `POST /user/list/page/vo` | Admin |

### [app-routes](server/src/routes/app-routes.ts)

| Method and path | Access |
| --- | --- |
| `POST /app/add` | Login |
| `POST /app/update` | Owner |
| `POST /app/delete` | Owner |
| `GET /app/download/:appId` | Owner |
| `GET /app/get/vo` | Featured |
| `POST /app/my/list/page/vo` | Login |
| `POST /app/awesome/list/page/vo` | Public |

### [app-admin-routes](server/src/routes/app-admin-routes.ts)

| Method and path | Access |
| --- | --- |
| `POST /app/admin/delete` | Admin |
| `POST /app/admin/update` | Admin |
| `POST /app/admin/list/page/vo` | Admin |
| `GET /app/admin/get/vo` | Admin |

### [chat-history-routes](server/src/routes/chat-history-routes.ts)

| Method and path | Access |
| --- | --- |
| `GET /chat-history/app/:appId` | Workspace |
| `POST /chat-history/admin/list/page/vo` | Admin |

### [workspace-routes](server/src/routes/workspace-routes.ts)

| Method and path | Access |
| --- | --- |
| `GET /app/:appId/workspace/preview` | Featured |
| `POST /app/:appId/workspace/preview` | Workspace |

### [agent-ws](server/src/routes/agent-ws.ts)

| Method and path | Access |
| --- | --- |
| `GET /app/:appId/agent/ws` | Workspace · WebSocket upgrade |

### [agent-capability-routes](server/src/routes/agent-capability-routes.ts)

| Method and path | Access |
| --- | --- |
| `GET /app/:appId/agent/bootstrap` | Workspace |
| `GET /app/:appId/agent/settings` | Workspace |
| `PATCH /app/:appId/agent/settings` | Workspace |
| `GET /app/:appId/agent/sessions` | Workspace |
| `POST /app/:appId/agent/sessions/:sessionId/resume` | Workspace |
| `GET /app/:appId/agent/skills` | Workspace |
| `POST /app/:appId/agent/skills/reload` | Workspace |
| `POST /app/:appId/agent/skills/install` | Workspace |
| `GET /app/:appId/agent/subagents` | Workspace |
| `GET /app/:appId/agent/memory` | Workspace |
| `DELETE /app/:appId/agent/memory` | Workspace |
| `GET /app/:appId/agent/hooks` | Workspace |
| `POST /app/:appId/agent/hooks` | Workspace |
| `PATCH /app/:appId/agent/hooks/:hookId` | Workspace |
| `DELETE /app/:appId/agent/hooks/:hookId` | Workspace |
| `GET /app/:appId/agent/teams` | Workspace |
| `GET /app/:appId/agent/teams/:teamName/tasks` | Workspace |

### [agent-mcp-routes](server/src/routes/agent-mcp-routes.ts)

| Method and path | Access |
| --- | --- |
| `GET /app/:appId/agent/mcp` | Workspace |
| `POST /app/:appId/agent/mcp` | Workspace |
| `PATCH /app/:appId/agent/mcp/:mcpId` | Workspace |
| `DELETE /app/:appId/agent/mcp/:mcpId` | Workspace |
| `POST /app/:appId/agent/mcp/:mcpId/test` | Workspace |

## Client call sites

- [Account API](client/src/shared/api/user-api.ts) covers registration, sign-in, sign-out, current user, profile changes, removal and pagination.
- [App API](client/src/shared/api/app-api.ts) covers ordinary and administrative app actions. [Download](client/src/shared/api/app-download.ts) reads a ZIP separately.
- [Chat history](client/src/shared/api/chat-history-api.ts) reads persisted messages. [Agent socket](client/src/pages/app-chat/use-agent-socket.ts) handles live turns, approval and replay.
- [Capabilities](client/src/pages/app-chat/chat/capability-api.ts) manage settings, sessions, skills, MCP, hooks, shell access and memory. [Preview](client/src/pages/app-chat/preview-api.ts) retrieves state and requests builds. The separate preview listener serves capability URLs under `/p/` without the API prefix.
