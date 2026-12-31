# Yukino Codegen browser client

React, TypeScript and Vite provide the workspace. Tailwind CSS and Base UI handle responsive components. TanStack Query caches API results, TanStack Form handles forms, and Zod validates responses and WebSocket messages.

## Development

Follow the [workspace setup](../README.md) first, including the local Sentry package build. From the root, use `pnpm dev` or run `pnpm dev:client` with a separate API. The default browser URL is [localhost:5173](http://localhost:5173). Run `pnpm --filter client check` for formatting, ESLint, TypeScript, Vitest and a production build.

Copy [.env.example](.env.example) to `.env.local` only for overrides. Restart Vite after a change. Production variables are baked into `dist/` at build time. All `VITE_*` values are public.

| Variable            | Behavior                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VITE_API_BASE_URL` | Defaults to `/api`. Use a root-relative path or HTTP(S) URL without credentials, query or fragment. The socket uses the same host and path with WS(S). |
| `VITE_SENTRY_DSN`   | Optional browser telemetry destination. Leave unset to skip initialization and the Vite plugin. Configure ingestion separately.                        |

The [Vite proxy](vite.config.ts) forwards `/api` and WebSocket upgrades to port 3000 by default. For a local server on port 3002, keep `VITE_API_BASE_URL=/api` and set `API_PROXY_TARGET=http://127.0.0.1:3002` in `client/.env.local`. Restart Vite after changing the target. This keeps browser requests on the page origin. Browsers treat `localhost` and `127.0.0.1` as different sites, so direct requests between them can lose the session cookie.

For a custom backend mount, coordinate the browser base, API cookie path and proxy. For cross-origin HTTP, allow the exact client origin on the server and keep browser and API on the same site for the session cookie. Deploy static assets with SPA fallback to `index.html` for browser paths. Route the API before applying that fallback. Use `pnpm preview` for a local build check on port 4173.

## Pages and permissions

| Route                           | What to check                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `/`                             | Featured apps, personal apps, initial prompt and sign-in flow                      |
| `/user/register`, `/user/login` | Account validation, password confirmation and redirect                             |
| `/app/chat/:id`                 | Live transcript, attachments, approvals, session controls, build state and preview |
| `/app/edit/:id`                 | Owner rename and administrator metadata editing                                    |
| `/admin/user-manage`            | Filters, roles, profile edits and deletion                                         |
| `/admin/app-manage`             | Filters, featured priority, editing and deletion                                   |
| `/admin/chat-manage`            | Message filters, pagination and message details                                    |

The server enforces [access rules](../AGENTS.md). Signed-in featured viewers receive the current preview without opening a writable socket. Only the owner can download source. Owners and administrators manage MCP, skills, hooks, memory and shell access in Capabilities. Enable shell access in Settings for Bash and `!` commands. Stop cancels the active run and clears queued follow-ups. Registration and login accept accounts of 4–256 characters and passwords of 8–128 characters. The initial prompt allows 4096 characters by default. Keep this limit aligned with the server when customizing it.

## Data flow

- [HTTP adapter](src/shared/api/http-client.ts) includes cookies and validates envelopes. An anonymous session probe can finish without redirecting. Login and logout reset cached identity-dependent data.
- [Schemas](src/shared/schemas) preserve database IDs as strings. UI roles are lowercase and administrative requests serialize them in uppercase.
- [Socket](src/pages/app-chat/use-agent-socket.ts) exchanges ready and hello messages, replays missing transcript events and reconnects. [Transcript state](src/pages/app-chat/use-agent-transcript.ts) handles gaps, duplicates, session switches and rewind. Keep both protocol schemas synchronized.
- [Preview controller](src/pages/app-chat/use-preview-controller.ts) polls the API while a build runs. Generated pages load in a sandboxed iframe on a separate origin. A failed rebuild can leave the last successful preview visible. Avoid sharing temporary preview URLs.

## Mobile verification

Test all routes at 320, 390, 768 and 1280 CSS pixels. Check page width, keyboard focus, long names and IDs, dialog scrolling, and touch access to navigation, filters and row actions. Admin records use labeled fields below 1024 pixels. At widths below 900 pixels the chat workspace switches between Chat and Preview while preserving the draft. Larger screens use resizable panes.

Exercise owner, administrator, featured viewer and anonymous states. Switch panes with a draft, use an IME, open the capabilities drawer, reconnect after an interruption, and verify that sign-out clears private data. Check the browser console for uncaught errors and test both successful and failed preview builds. Use Tailwind utility classes for layout and reserve [global CSS](src/index.css) for design tokens and shared rules.
