# Yukino Codegen Server

TypeScript/Hono backend for code generation, backed by the
`@yukino.js/yukino/sdk` AgentSession API, PostgreSQL and optional Redis/MinIO.

## Local setup

The workspace currently depends on the sibling Yukino checkout through
`file:../../yukino-code/packages/yukino`. Build that package before refreshing
this workspace's dependencies. From `server/`:

```bash
pnpm -C ../../yukino-code/packages/yukino build
pnpm install
cp .env.example .env
pnpm prisma:generate
pnpm db:deploy
pnpm dev
```

Use the PostgreSQL and Redis endpoints from your local Docker Compose setup.
For the shared `~/github/hangtiancheng/docker-compose.yml`, the published
endpoints are `localhost:5432`, `localhost:6379` and MinIO at `localhost:9000`.
The PostgreSQL username/password and MinIO credentials must match that
Compose project's `.env`. Create the `yukino_codegen` database before deploying
migrations. Store credentials only in ignored local configuration files.

The API listens on port `3000` under `/api` by default. The separate static
preview listener uses port `3001`. The frontend normally runs on port `5173`.

## Model configuration

The server selects the `ds-openai` provider by name from
`~/.yukino/config.yaml`. Its protocol, endpoint, key, model, thinking level,
context window and output limit are inherited from that provider.

```dotenv
AI_PROVIDER=ds-openai
AI_CODE_MODE=on
AI_CODE_MODE_INLINE_BUDGET=12000
AI_MAX_ITERATIONS=40
# YUKINO_CONFIG_PATH=/absolute/path/to/config.yaml
```

`AI_PROTOCOL`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_CONTEXT_WINDOW` and
`AI_MAX_OUTPUT_TOKENS` override individual provider fields. Supplying both
`AI_BASE_URL` and `AI_MODEL` also supports a complete environment-based
provider without a Yukino config file. Missing named providers are reported as
configuration errors. Workspace model/thinking selections take precedence over
provider defaults.

`AI_CODE_MODE` accepts:

- `off`: direct tools.
- `on`: direct tools and CodeMode.
- `only`: CodeMode for eligible tool calls; control tools remain direct.

There is currently no embedding or vector database pipeline in this server.
If one is added, its provider/model should be configured independently of the
chat model. The local `ali-openai` provider can be used for that purpose.

## SDK lifecycle and isolation

`src/agent-runtime/` owns one live `AgentSession` per `(owner, app)` workspace.
The SDK owns the agent loop, CodeMode VM, retries, compaction, model replacement,
queue delivery and resource disposal. The host owns authentication, database
transcripts/context, Git snapshots, per-user turn fairness and cross-instance
session claims.

SDK sessions use `persist: false`; the existing database remains the durable
source. Restoring saved context does not replay tool calls. `/clear` and
conversation rewind rotate SDK state together with host state. Model replacement
retains conversation, permissions and sandbox settings, then reloads the current
workspace MCP configuration.

Project-local executable configuration is disabled in generated workspaces.
MCP servers and hooks come from authenticated workspace settings. MCP reload uses
the SDK runtime's source owner, so repeated reloads can replace existing
registrations. Removing all servers retains a usable manager for future additions.

CodeMode calls share the registry, permission checker and sandbox rules used by
direct calls. Plan approval waits inside the SDK tool call; acceptance, revision
feedback, cancellation and expiry settle that wait. Context reminders are
synchronized between runs so they cannot interrupt pending tool-result batches.
Subagent commands, skill forks and workflow commands run inside SDK host
operations to preserve execution ownership and cancellation.

## WebSocket and HTTP API

`GET /api/app/:appId/agent/ws` is authenticated using the HTTP session cookie.
Owners/admins can run the agent; other authorized watchers are read-only.
Reconnects can replay persisted events after a sequence number.

The protocol supports steering, follow-ups, permission/question responses, plan
approval, task/subagent activity, model/thinking selection, Bash, skills, workflows
and rewind. Terminal account and session commands are not exposed by this
multi-user service.

Useful HTTP route groups:

| Route                                        | Purpose                                 |
| -------------------------------------------- | --------------------------------------- |
| `GET /api/health`                            | Basic service health                    |
| `/api/user/*`                                | Registration, login and user management |
| `/api/app/*`                                 | App CRUD, downloads and agent access    |
| `/api/chat-history/*`                        | Persisted chat history                  |
| `/api/management/*`                          | Operational health and metrics          |
| `GET/POST /api/app/:appId/workspace/preview` | Static build status / build request     |

IDs are serialized as strings at JSON boundaries. Request schemas use Zod.

## Workspace previews

Generated files live under `tmp/code_output/{appId}/`. Preview builds use
Yukino's OS sandbox: Linux bubblewrap or macOS seatbelt. An unavailable sandbox
fails without executing the build. Build subprocesses receive a reduced
environment with a separate temporary home/cache.

The server installs dependencies when manifests change and runs
`npm run build -- --base=./`. Projects need a Vite-compatible build script that
produces `dist/index.html`. Successful builds publish private snapshots atomically;
failed builds preserve the last successful preview. Paths and symlinks must remain
inside the snapshot. Capability URLs expire with the workspace.

Set `PREVIEW_PUBLIC_URL` to a separate public origin when deploying. Other settings
include `PREVIEW_HOST`, `PREVIEW_PORT` and `WORKSPACE_BUILD_TIMEOUT_MS`.

## Storage and infrastructure

PostgreSQL is required. Redis backs HTTP sessions and rate limiting when
`REDIS_URL` is configured; otherwise development uses in-memory stores.
`STORAGE_DRIVER=local|minio` selects file storage. Production validation requires
Redis, MinIO, explicit credentials, non-default secrets and restricted CORS origins.

See `.env.example` and `src/config/` for the complete configuration. Runtime limits
include `AGENT_MAX_CONCURRENT_TURNS`, `AGENT_MAX_CONNECTIONS_PER_WORKSPACE`,
`AGENT_WORKSPACE_IDLE_MS`, `AGENT_WS_MAX_MESSAGE_BYTES` and
`AGENT_TURN_CLAIM_STALE_MS`.

## Validation

From `server/`:

```bash
pnpm happy:fix
```

This runs type checking, formatting/lint fixes, the build and all backend tests.
The tests include real SDK/CodeMode assembly, read/write execution, model/context
replacement, approval/cancellation, MCP ownership/reload, async event persistence,
iteration limits and preview builds.

With the local server running and the configured LLM accessible:

```bash
pnpm test:live
```

The opt-in live test registers a test account, authenticates over HTTP, connects
the agent WebSocket, asks the real model to write a file through CodeMode, verifies
the file and deletes its test app. It makes billable LLM calls. `SMOKE_BASE` can
override the API URL; the file assertion assumes a local server workspace.

Other commands:

```bash
pnpm test
pnpm typecheck
pnpm lint:fix
pnpm prisma:validate
pnpm build
pnpm start
```
