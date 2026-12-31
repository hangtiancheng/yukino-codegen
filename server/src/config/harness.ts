import {
  loadConfig,
  RuntimePreferencesSchema,
  resolveDefaultProvider,
} from "@yukino.js/yukino/config";
import type { Env } from "./env.schema.js";

// Read only operator-owned defaults. Workspace integrations and permissions are
// supplied separately.
function readHarnessDefaults(env: Env) {
  const global = loadConfig(env.YUKINO_CONFIG_PATH, { allowEmptyProviders: true });
  const named = env.AI_PROVIDER;
  const matches = named ? global.providers.filter((p) => p.name === named) : [];
  if (named && matches.length !== 1)
    throw new Error(`Configure provider "${named}" exactly once in Yukino YAML`);
  const provider = named
    ? matches[0]
    : global.providers.length
      ? resolveDefaultProvider(global.providers, global.default_provider)
      : undefined;
  return {
    provider,
    preferences: RuntimePreferencesSchema.parse(global),
    coordinator: !!global.enable_coordinator_mode,
    skills: global.skills,
    shellPath: global.shell_path,
    shellCommandPrefix: global.shell_command_prefix,
  };
}

// Health probes, discovery, skill catalogs and sessions share one startup
// snapshot. A new validated environment gets an independent snapshot.
const defaults = new WeakMap<Env, ReturnType<typeof readHarnessDefaults>>();
export function harnessDefaults(env: Env) {
  let settings = defaults.get(env);
  if (!settings) {
    settings = readHarnessDefaults(env);
    defaults.set(env, settings);
  }
  return settings;
}
