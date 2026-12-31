# Yukino Codegen Server

TypeScript/Hono backend for code generation, backed by the
`createAgentSession` API from `@yukino.js/yukino`, PostgreSQL and optional Redis/MinIO.

## Start the service

Complete the [workspace setup](../README.md). Run `pnpm db:deploy` from the root against the intended PostgreSQL database, then `pnpm dev:server`. The API defaults to `http://localhost:3000/api`, the static preview listener to `127.0.0.1:3001`, and Vite to port 5173. Configure these in [.env.example](.env.example) and copy the values you need into an ignored `.env`. The [environment schema](src/config/env.schema.ts) is authoritative.

The development process watches TypeScript. Restart it after editing the environment, provider YAML or [site generation instructions](prompts/site-generator-system-prompt.md). The prompt is loaded relative to the module and receives the absolute workspace directory. Keep the `prompts/` directory next to `dist/` in deployments.

## Accounts and application access

Registration creates an ordinary user. To provision an administrator, verify the registered account and change that user's `userRole` to `ADMIN` through an authorized database administration process. Passwords use asynchronous scrypt. Legacy hashes fail verification and require reset or reprovisioning. Administrators never receive password hashes in API results.

The server rotates the opaque session cookie on login. It uses HttpOnly, SameSite=Lax, the API path and Secure in production. The default lifetime is seven days. Each authenticated HTTP request, socket message and server heartbeat rechecks the current account. Logout, expiry, role changes and account deletion therefore affect existing connections.

Owners can rename, download and delete their applications. Administrators manage metadata through separate routes. Priority 99 publishes an app to the featured list, including its initial prompt. Signed-in visitors may open featured previews. Only owners and administrators can start builds, inspect logs or access transcripts and agent sessions. Deleting an app closes the local runtime and revokes its preview. Database soft deletion leaves files on disk. Plan a retention policy for workspaces, transcripts, Git history and backups.

## Harness configuration

The service loads one SDK configuration snapshot at startup. Edit
`~/.yukino/config.yaml` or set `YUKINO_CONFIG_PATH` to an operator-owned file.
Restart the service after changes. An explicit file must exist and pass SDK validation,
including when the model endpoint comes from the environment.

Example preferences to merge into the provider file follow.

```yaml
code_mode:
  mode: "on"
  inline_budget: 12000
enable_coordinator_mode: false
auto_retry: true
auto_compaction: true
steering_mode: all
follow_up_mode: one-at-a-time
```

SDK defaults apply when settings are omitted. CodeMode defaults to `off`. Use
`on` for direct tools plus CodeMode, or `only` for CodeMode on eligible tools.
When upgrading, move CodeMode and coordinator settings from the environment into
YAML. The SDK queue settings apply to SDK delivery. Codegen schedules queued
user turns separately and enforces its own concurrency and time limits.

| Setting                                     | Source and precedence                                                                                                                                     |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider                                    | `AI_PROVIDER` selects a name, otherwise the SDK uses `default_provider`. An unknown or ambiguous name fails configuration.                                |
| Model                                       | The workspace selection overrides `AI_MODEL`, which overrides the provider model. A new model uses fresh SDK defaults for model-specific fields.          |
| Thinking                                    | The workspace level overrides the selected model's supported default.                                                                                     |
| Endpoint                                    | With no `AI_PROVIDER`, setting both `AI_BASE_URL` and `AI_MODEL` selects a standalone provider. YAML credentials stay with their original endpoint.       |
| Other model settings                        | Optional `AI_API_KEY`, `AI_PROTOCOL`, `AI_CONTEXT_WINDOW` and `AI_MAX_OUTPUT_TOKENS` override provider fields.                                            |
| Permissions, memory, sandbox, hooks and MCP | Only workspace settings apply. The agent shell sandbox disables network access.                                                                           |
| Skills and shell                            | The service honors YAML `skills.paths`, `skills.disabled`, `shell_path` and `shell_command_prefix`. Relative skill paths resolve from the YAML directory. |
| Service limits                              | `AI_MAX_ITERATIONS` caps model stream requests per run (0 by default, disabled). The turn timeout and concurrency limits still apply.                     |

To remove an existing 40-request cap, delete `AI_MAX_ITERATIONS=40` from
`server/.env` or set it to `0` and restart the server. Set a positive integer
to bound model calls per run, including retries that open a new stream.

A settings patch containing only `permissionMode` applies to subsequent tool
checks even during generation. Outstanding tool requests still need a response.
Resolve any pending plan approval before switching modes.

Without a global file, supply a standalone provider. Global YAML environment
blocks and generated project configuration cannot change deployment policy.

## Worker deployment

Workspace owners and admins can manage integrations in Capabilities. Apply the
workspace shell migration before upgrading. Shell access defaults to off for
new and existing workspaces. Enable it in Settings to allow the Bash tool,
including CodeMode calls and manual `!` or `!!` commands. Configure the shell
sandbox separately. Automatic memory and hooks have their own switches.
A hook runs when both its active flag and the workspace hook switch are on.
Hooks use the SDK timeout of 30 seconds.

Restrict registration and access to trusted users unless each tenant runs in
an isolated environment. Local MCP servers and hooks can run commands with the
worker's operating-system permissions independently of the shell switch and
shell sandbox. Give each tenant a low-privilege identity, a private HOME and
temporary directory, a workspace mount and a restricted network. Installed
skills and user-level memory belong to that HOME. Workspace memory APIs only
operate on the project directory. Set `enable_coordinator_mode: true` in YAML
to restrict the leader to coordination while a team is active.

Apply the Prisma migrations before starting the server. Drain old writers before
upgrading. Use sticky routing per workspace across replicas. One server holds the
workspace lease until disposal or expiry. Keep clocks synchronized. Agent turns
time out after `AGENT_TURN_TIMEOUT_MS`. Deploy the matching client for approval IDs.
Legacy checkpoints that only recorded a message count cannot restore conversations.

## SDK lifecycle and isolation

`src/agent-runtime/` owns one live `AgentSession` per `(owner, app)` workspace.
The SDK owns the agent loop, CodeMode VM, retries, compaction, model replacement,
queue delivery and resource disposal. The host owns authentication, database
transcripts/context, Git snapshots, per-user turn fairness and cross-instance
session claims.

SDK sessions use `persist: false`. PostgreSQL remains the durable source. Restoring saved context does not replay tool calls. `/clear` and
conversation rewind rotate SDK state together with host state. Model replacement
retains conversation, permissions and sandbox settings, then reloads the current
workspace MCP configuration.

Project-local executable configuration is disabled in generated workspaces.
MCP servers and hooks come from authenticated workspace settings. MCP reload uses
the SDK runtime's source owner, so repeated reloads can replace existing
registrations. Removing all servers retains a usable manager for future additions.

CodeMode calls share the registry, permission checker and sandbox rules used by
direct calls. Plan approval waits inside the SDK tool call. Acceptance, revision
feedback, cancellation and expiry settle that wait. Context reminders are
synchronized between runs so they cannot interrupt pending tool-result batches.
Subagent commands, skill forks and workflow commands run inside SDK host
operations to preserve execution ownership and cancellation.

## WebSocket and HTTP API

`GET /api/app/:appId/agent/ws` is authenticated using the HTTP session cookie.
The workspace owner and admins have access to agent history and live interactions.
Reconnects can replay persisted events after a sequence number.

The protocol supports steering, follow-ups, permission/question responses, plan
approval, task/subagent activity, model/thinking selection, Bash, skills, workflows
and rewind. Terminal account and session commands are not exposed by this
multi-user service.

The [route inventory](../AGENTS.md) covers every method and access level.

| Route                                        | Purpose                                 |
| -------------------------------------------- | --------------------------------------- |
| `GET /api/health`                            | Basic service health                    |
| `/api/user/*`                                | Registration, login and user management |
| `/api/app/*`                                 | App CRUD, downloads and agent access    |
| `/api/chat-history/*`                        | Persisted chat history                  |
| `/api/management/*`                          | Operational health and metrics          |
| `GET/POST /api/app/:appId/workspace/preview` | Static build status / build request     |

IDs are serialized as strings at JSON boundaries. Request schemas use Zod. HTTP 400 reports invalid parameters, 401 an absent session, 403 denied access, 404 a missing resource, 409 a conflict and 413 an oversized body. The default body limit is 1 MiB.

After `ready`, send `hello` with the last applied `afterSequence`. Reset to zero for a changed session or a lower server watermark after a rewind. Apply contiguous events in order. A `run` has a unique request ID and up to 50,000 input characters. Each run, including commands, counts against `LLM_RATE_LIMIT` per user in `LLM_RATE_LIMIT_WINDOW_SECONDS` (10 in 60 seconds by default). A rate-limited socket receives a recoverable `rate_limited` error. Normal messages default to 512 KiB. Uploaded images have a separate frame limit. Slow or overloaded connections may close with 1013. Review the [wire schemas](src/agent-runtime/protocol.ts) when changing message types.

## Workspace previews

Generated files live under `tmp/code_output/{appId}/`. Preview builds use
Yukino's OS sandbox with Linux bubblewrap or macOS seatbelt. An unavailable sandbox
fails without executing the build. Build subprocesses receive a reduced
environment with a separate temporary home/cache.

The server installs dependencies when manifests change and runs
`npm run build -- --base=./`. Projects need a Vite-compatible build script that
produces `dist/index.html`. Successful builds publish snapshots atomically. A failed build preserves the previous preview. The server copies regular files and directories, skips links, and retains the latest two successful revisions. Anyone with a capability URL can read that revision until retirement, disposal or restart.

Preview commands run with network access for npm installation and builds. A reduced environment and restricted writes do not guarantee confidentiality of host files or network resources. Run untrusted builds inside an isolated worker or container with limited mounts, outbound filtering and resource limits. Keep credentials and other tenants' data outside that worker.

Set `PREVIEW_PUBLIC_URL` to a separate public origin when deploying. Other settings
include `PREVIEW_HOST`, `PREVIEW_PORT` and `WORKSPACE_BUILD_TIMEOUT_MS`.

## Deployment and health

1. Set `NODE_ENV=production`, `DATABASE_URL`, `REDIS_URL`, a narrow list of bare origins in `CORS_ALLOWED_ORIGINS` and a separate `PREVIEW_PUBLIC_URL`. Use HTTPS and a dedicated preview hostname. Forward `/p/` to the preview listener and the API mount, including upgrades, to the Hono listener.
2. Generate a private `MCP_SECRET_KEY` with `openssl rand -base64 32`. Keep it stable across workers and restarts to decrypt saved MCP credentials. Back it up separately from the database. The development default is rejected in production.
3. Configure `STORAGE_DRIVER=minio`, endpoint, port, TLS, bucket, public URL and access credentials. Create the bucket before startup. Development can use local storage and in-memory sessions and rate limits. Redis shares sessions and rate limits across processes. Project files and preview snapshots still require local disk.
4. Run `pnpm db:status`, back up data, drain old writers, apply `pnpm db:deploy`, then start the matching build with `pnpm start`. Install runtime dependencies and persist `server/tmp/code_output/`. Use `pnpm db:migrate` only for authoring migrations in development. Never edit generated Prisma sources by hand.
5. Verify `GET /api/health` for liveness and `GET /api/management/health` for readiness. The latter checks PostgreSQL, storage and configured services. It returns 503 on failure and marks skipped probes `disabled`. The optional model probe makes billable requests. Restrict management endpoints, including Prometheus and info, at ingress. Send SIGTERM or SIGINT for graceful shutdown.

## Verification

From the repository root, run `pnpm --filter server check` for validation, Prisma generation, Biome checks, types, Vitest and Rollup. Run `pnpm --filter server check:fix` to apply automatic fixes first. Offline tests cover SDK assembly, persistence, replay, cancellation, permissions, tools, concurrency, archive streaming, route registration and preview lifecycle. Preview command tests use a test sandbox and also check refusal when isolation is unavailable.

For integration tests, create a disposable database and select a Redis database reserved for testing. Omitting `TEST_REDIS_URL` uses in-memory stores. These commands create and delete test records.

```sh
export TEST_DATABASE_URL=postgresql://localhost/yukino_codegen_test
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:deploy
TEST_REDIS_URL=redis://localhost:6379/15 pnpm test:integration
```

The integration suite runs a loopback HTTP server with a temporary project directory and an offline provider. It tracks every registered method and path, fails on missing route coverage, and checks validation, role refresh, private and featured access, ZIP downloads, WebSocket replay, command limits and deletion. The suite checks owner configuration and denies capability changes from featured viewers. Use a dedicated database even though the suite cleans up its own rows.

`pnpm test:live` targets a running local API using `SMOKE_BASE` (default `http://localhost:3000/api`). It registers an account and asks a real model to write a file through CodeMode. Enable CodeMode for that test and use a disposable environment. It incurs provider charges and expects local access to the workspace. The smoke test deletes its app and can leave test account and workspace data behind.
