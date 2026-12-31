# Yukino Codegen

Yukino Codegen turns a prompt into a Vite project. A React workspace streams agent events over WebSocket, shows build logs and opens the generated site in an isolated preview origin. The Hono service owns accounts, PostgreSQL transcripts, Git checkpoints, project downloads and the Yukino SDK session.

- [Server guide](server/README.md) covers providers, worker isolation, migrations, previews and operations.
- [Client guide](client/README.md) covers routes, the API proxy, mobile interaction and browser testing.
- [API inventory](AGENTS.md) lists methods, paths, access levels and client call sites.
- [License](LICENSE) is MIT.

## Local setup

Use Node.js 24.6 or later, pnpm 12.10.1, npm, Git and a PostgreSQL database. Native SDK dependencies may require a compiler toolchain. For preview builds, install bubblewrap and enable user namespaces on Linux, or use macOS with seatbelt. Redis and MinIO are optional in development.

Two dependencies use local `file:` paths. Keep these three checkouts under the same parent directory and build the sibling packages before installation. Prebuilt siblings can be used directly.

```text
parent/
  yukino-code/packages/yukino/
  yukino-sentry/sentry/
  yukino-codegen/
```

From the Codegen root, after installing the siblings' own dependencies, run any missing builds and prepare the workspace.

```sh
pnpm -C ../yukino-code/packages/yukino build
pnpm -C ../yukino-sentry/sentry build
pnpm setup
cp -n server/.env.example server/.env
```

Create a dedicated database, set `DATABASE_URL` in `server/.env`, and configure a model. Choose a provider from the operator's Yukino YAML or set `AI_BASE_URL`, `AI_MODEL` and any required `AI_API_KEY`. The default client needs no environment file. Keep credentials out of browser variables and source control.

```sh
pnpm db:deploy
pnpm dev
```

Keep registration private on a shared host. Workspace owners can configure shell commands, MCP servers and hooks that run with worker permissions. See [worker deployment](server/README.md#worker-deployment) before exposing the service to other users.

Visit [localhost:5173](http://localhost:5173), register and sign in. Creating a project and sending prompts can incur model charges. The [API liveness endpoint](http://localhost:3000/api/health) runs on port 3000. The preview listener on port 3001 serves temporary capability URLs. The browser reaches the API and WebSocket through Vite's `/api` proxy.

## Commands

Use `pnpm <script>`. Use `pnpm` to list scripts. Commands with a workspace suffix also accept the other workspace name.

| Script                                 | Effect                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `setup`                                | Frozen installation and Prisma generation                                                    |
| `dev`                                  | Start both development servers                                                               |
| `dev:server`, `dev:client`             | Start one development server                                                                 |
| `check`, `ci`                          | Validate and generate Prisma, check formatting, lint, typecheck, run offline tests and build |
| `check:fix`, `fix`                     | Format, apply lint fixes and run all checks                                                  |
| `format`, `fmt`, `format:check`        | Write formatting or check it                                                                 |
| `lint`, `lint:fix`                     | Report issues or apply fixes                                                                 |
| `typecheck`, `tc`                      | Check TypeScript                                                                             |
| `test`, `t`                            | Run both Vitest suites                                                                       |
| `build`, `b`                           | Produce client and server distributions                                                      |
| `start`, `preview`                     | Start the built API or serve the client build locally                                        |
| `prisma:validate`, `prisma:generate`   | Validate the schema or refresh generated TypeScript                                          |
| `db:status`, `db:migrate`, `db:deploy` | Inspect status, create development migrations or apply existing migrations                   |
| `test:integration`                     | Exercise real PostgreSQL and optional Redis with an offline provider                         |
| `test:live`                            | Exercise a running server and a real, potentially billable model                             |

Scope `dev`, `build`, `test`, `typecheck`, `lint`, `lint:fix`, `format` and `format:check` with `:server` or `:client`. For example, check client formatting with `pnpm format:check:client`. For watch mode use `pnpm --filter server test:watch` or `pnpm --filter client test:watch`.

## Verification and deployment

Run `pnpm check` on every change. This regenerates tracked Prisma sources, so review any resulting diff. Integration and live tests are separate opt-ins. The [server guide](server/README.md) explains how to isolate them.

Deploy the matching API, client, prompt template and schema together. Keep browser and API on the same site, forward WebSocket upgrades, restrict management routes, and serve generated content from a different origin. Before upgrading, back up the database and workspace files. Accounts using retired legacy hashes require a password reset or reprovisioning. The new session cookie is scoped to the API mount. Existing users should sign in again.
