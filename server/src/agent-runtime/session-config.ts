import type { AgentSessionOptions } from "@yukino.js/yukino";
import { harnessDefaults } from "../config/harness.js";
import { env } from "../config/index.js";
import type { AgentWorkspaceModel } from "../generated/prisma/models/AgentWorkspace.js";
import { buildHookConfigs } from "./hook-runtime.js";
import { toYukinoMcpConfig } from "./mcp-config.js";
import { buildProviderConfig } from "./provider.js";
import type { AgentStores } from "./stores.js";
import { toYukinoMode, workspaceCapabilities } from "./workspace-policy.js";

export async function workspaceSessionConfig(
  workspace: AgentWorkspaceModel,
  stores: Pick<AgentStores, "mcp" | "hooks">,
) {
  const defaults = harnessDefaults(env);
  const provider = buildProviderConfig(env, workspace.modelOverride, workspace.thinkingLevel);
  const settings = workspaceCapabilities(workspace);
  const [mcp, hooks] = await Promise.all([
    stores.mcp.listEnabled(workspace.id),
    settings.hooksEnabled ? stores.hooks.listEnabled(workspace.id) : [],
  ]);
  return {
    provider,
    permissions: toYukinoMode(workspace.permissionMode),
    persist: false,
    disabled: true,
    config: {
      ...defaults.preferences,
      providers: [provider],
      enable_coordinator_mode: defaults.coordinator,
      ...(defaults.skills && { skills: defaults.skills }),
      ...(defaults.shellPath && { shell_path: defaults.shellPath }),
      ...(defaults.shellCommandPrefix && { shell_command_prefix: defaults.shellCommandPrefix }),
      enable_memory: settings.memoryEnabled,
      hooks: buildHookConfigs(hooks),
      mcp_servers: mcp.map(toYukinoMcpConfig).filter((config) => config !== null),
      sandbox: {
        enabled: settings.sandboxEnabled,
        auto_allow: settings.sandboxAutoAllow,
        enable_network: false,
      },
    },
  } satisfies AgentSessionOptions;
}
