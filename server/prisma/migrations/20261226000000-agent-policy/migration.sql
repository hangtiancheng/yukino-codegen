ALTER TABLE "agent_workspaces"
  ALTER COLUMN "permission_mode" SET DEFAULT 'DEFAULT',
  ALTER COLUMN "memory_enabled" SET DEFAULT false,
  ALTER COLUMN "hooks_enabled" SET DEFAULT false;
ALTER TABLE "agent_hooks" ALTER COLUMN "timeout_ms" SET DEFAULT 30000;
ALTER TABLE "agent_workspaces" ADD COLUMN "runtime_owner" UUID, ADD COLUMN "runtime_until" TIMESTAMP(3);
