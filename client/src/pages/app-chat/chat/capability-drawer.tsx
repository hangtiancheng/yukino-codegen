import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { AppId } from "@/shared/schemas";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/ui";
import {
  clearAgentMemory,
  type AgentHook,
  saveHook,
  deleteHook,
  listHooks,
  hookEvents,
  installAgentSkill,
  setMcpEnabled,
  createMcpServer,
  deleteMcpServer,
  getAgentSettings,
  listAgentMemory,
  listAgentSessions,
  listAgentSkills,
  listMcpServers,
  mcpTransports,
  type McpCreateInput,
  type McpTransport,
  PERMISSION_MODES,
  type PermissionMode,
  reloadAgentSkills,
  resumeAgentSession,
  testMcpServer,
  updateAgentSettings,
} from "./capability-api";

const formatPermissionMode = (mode: string): string =>
  mode.replace(/_/g, " ").toLowerCase();

export type CapabilityDrawerProps = {
  readonly appId: AppId;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly canManage: boolean;
  readonly onNewSession: () => void;
  readonly onPermissionModeChange?: (mode: PermissionMode) => void;
};

export function CapabilityDrawer({
  appId,
  open,
  onClose,
  canManage,
  onNewSession,
  onPermissionModeChange,
}: CapabilityDrawerProps): ReactNode {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="border-b px-4 py-3">
          <SheetTitle className="text-base">Capabilities</SheetTitle>
        </SheetHeader>
        <Tabs
          defaultValue="settings"
          className="min-h-0 flex-1 gap-0 overflow-hidden"
        >
          <TabsList className="mx-3 mt-3 mb-1 grid h-auto! w-auto shrink-0 grid-cols-3 gap-1 [&_button]:h-9">
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="sessions">Sessions</TabsTrigger>
            <TabsTrigger value="memory">Memory</TabsTrigger>
            <TabsTrigger value="mcp">MCP</TabsTrigger>
            <TabsTrigger value="skills">Skills</TabsTrigger>
            <TabsTrigger value="hooks">Hooks</TabsTrigger>
          </TabsList>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <TabsContent value="mcp">
              <McpTab appId={appId} canManage={canManage} />
            </TabsContent>
            <TabsContent value="skills">
              <SkillsTab appId={appId} canManage={canManage} />
            </TabsContent>
            <TabsContent value="hooks">
              <HooksTab appId={appId} canManage={canManage} />
            </TabsContent>
            <TabsContent value="settings">
              <SettingsTab
                appId={appId}
                canManage={canManage}
                onPermissionModeChange={onPermissionModeChange}
              />
            </TabsContent>
            <TabsContent value="sessions">
              <SessionsTab
                appId={appId}
                canManage={canManage}
                onNewSession={onNewSession}
              />
            </TabsContent>
            <TabsContent value="memory">
              <MemoryTab appId={appId} canManage={canManage} />
            </TabsContent>
          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function useCapability<T>(
  appId: AppId,
  resource: string,
  load: (id: AppId) => Promise<T>,
) {
  const client = useQueryClient();
  const queryKey = ["agent", appId, resource];
  const { data, isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => load(appId),
    staleTime: 0,
  });
  return {
    data,
    loading: isLoading,
    error: error?.message,
    reload: () => {
      void refetch();
    },
    setData: (value: T) => client.setQueryData(queryKey, value),
  };
}

function reportFailure(error: unknown) {
  toast.error(error instanceof Error ? error.message : "Request failed");
}

function StatusLine({
  loading,
  error,
}: {
  readonly loading: boolean;
  readonly error: string | undefined;
}): ReactNode {
  if (loading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" /> Loading…
      </p>
    );
  }
  if (error !== undefined)
    return <p className="text-sm text-destructive">{error}</p>;
  return null;
}

function McpTab({
  appId,
  canManage,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
}): ReactNode {
  const { data, loading, error, reload } = useCapability(
    appId,
    "mcp",
    listMcpServers,
  );
  const [adding, setAdding] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, string>>({});

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground">
        Owner or admin access required.
      </p>
    );
  }

  const runTest = (id: string): void => {
    setTestResult((current) => ({ ...current, [id]: "testing…" }));
    testMcpServer(appId, id)
      .then((result) =>
        setTestResult((current) => ({
          ...current,
          [id]: result.connected
            ? `connected · ${String(result.toolCount)} tools`
            : (result.error ?? "failed"),
        })),
      )
      .catch((cause: unknown) =>
        setTestResult((current) => ({
          ...current,
          [id]: cause instanceof Error ? cause.message : "failed",
        })),
      );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">MCP servers</h3>
        <div className="flex gap-1">
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={reload}
            aria-label="Refresh"
            title="Refresh"
          >
            <RefreshCw />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAdding((value) => !value)}
          >
            <Plus data-icon="inline-start" />
            Add
          </Button>
        </div>
      </div>
      <StatusLine loading={loading} error={error} />
      {adding ? (
        <McpForm
          appId={appId}
          onDone={() => {
            setAdding(false);
            reload();
          }}
        />
      ) : null}
      <ul className="flex flex-col gap-2">
        {(data ?? []).map((server) => (
          <li
            key={server.id}
            className="rounded-lg border border-border p-2.5 text-sm"
          >
            <div className="flex items-center gap-2">
              <span className="font-medium">{server.name}</span>
              <span className="text-[10px] text-muted-foreground/70 uppercase">
                {server.transport}
              </span>
              <Badge
                variant={
                  server.status === "CONNECTED"
                    ? "success"
                    : server.status === "ERROR"
                      ? "destructive"
                      : "secondary"
                }
                className="ml-auto text-[10px]"
              >
                {server.status.toLowerCase()}
              </Badge>
            </div>
            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
              {server.command ?? server.url ?? ""}
            </p>
            {testResult[server.id] !== undefined ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {testResult[server.id]}
              </p>
            ) : null}
            <div className="mt-2 flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => runTest(server.id)}
              >
                Test
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void setMcpEnabled(appId, server.id, !server.enabled)
                    .then(reload)
                    .catch(reportFailure);
                }}
              >
                {server.enabled ? "Disable" : "Enable"}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${server.name}`}
                onClick={() => {
                  void deleteMcpServer(appId, server.id)
                    .then(reload)
                    .catch(reportFailure);
                }}
              >
                <Trash2 />
              </Button>
            </div>
          </li>
        ))}
        {!loading && (data ?? []).length === 0 ? (
          <li className="text-sm text-muted-foreground">
            No MCP servers configured.
          </li>
        ) : null}
      </ul>
    </div>
  );
}

type KeyValue = { key: string; value: string };

function McpForm({
  appId,
  onDone,
}: {
  readonly appId: AppId;
  readonly onDone: () => void;
}): ReactNode {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [secrets, setSecrets] = useState<KeyValue[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = (): void => {
    setSaving(true);
    setError(undefined);
    const secretMap = Object.fromEntries(
      secrets
        .filter((row) => row.key.trim().length > 0)
        .map((row) => [row.key.trim(), row.value]),
    );
    const [cmd, ...args] = command.trim().split(/\s+/u).filter(Boolean);
    const body: McpCreateInput = {
      name: name.trim(),
      transport,
      ...(transport === "stdio"
        ? {
            command: cmd ?? "",
            args,
            ...(Object.keys(secretMap).length > 0 && { env: secretMap }),
          }
        : {
            url: url.trim(),
            ...(Object.keys(secretMap).length > 0 && { headers: secretMap }),
          }),
    };
    createMcpServer(appId, body)
      .then(() => onDone())
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error ? cause.message : "Failed to create server",
        ),
      )
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
      <Input
        placeholder="Name (letters, digits, . _ -)"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Select
        items={mcpTransports.map((item) => ({ value: item, label: item }))}
        value={transport}
        onValueChange={(value) =>
          setTransport(mcpTransports.find((item) => item === value) ?? "stdio")
        }
      >
        <SelectTrigger className="w-full" aria-label="Transport">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {mcpTransports.map((value) => (
            <SelectItem key={value} value={value}>
              {value}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {transport === "stdio" ? (
        <Input
          className="font-mono"
          placeholder="Command, e.g. npx -y @modelcontextprotocol/server-filesystem ."
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
      ) : (
        <Input
          className="font-mono"
          placeholder="https://server.example.com/mcp"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      )}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {transport === "stdio" ? "Env" : "Headers"} (secret)
          </span>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="text-primary"
            onClick={() =>
              setSecrets((rows) => [...rows, { key: "", value: "" }])
            }
          >
            Add entry
          </Button>
        </div>
        {secrets.map((row, index) => (
          <div key={index} className="flex gap-1">
            <Input
              className="w-1/3 text-xs"
              placeholder="KEY"
              value={row.key}
              onChange={(event) =>
                setSecrets((rows) =>
                  rows.map((item, i) =>
                    i === index ? { ...item, key: event.target.value } : item,
                  ),
                )
              }
            />
            <Input
              className="flex-1 text-xs"
              placeholder="value"
              type="password"
              value={row.value}
              onChange={(event) =>
                setSecrets((rows) =>
                  rows.map((item, i) =>
                    i === index ? { ...item, value: event.target.value } : item,
                  ),
                )
              }
            />
          </div>
        ))}
      </div>
      {error !== undefined ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : null}
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={saving || name.trim().length === 0}
          onClick={submit}
        >
          {saving ? <Spinner data-icon="inline-start" /> : null}
          Create
        </Button>
      </div>
    </div>
  );
}

function SkillsTab({
  appId,
  canManage,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
}): ReactNode {
  const { data, loading, error, setData } = useCapability(
    appId,
    "skills",
    listAgentSkills,
  );
  const [source, setSource] = useState("");
  const [installing, setInstalling] = useState(false);
  const install = async () => {
    setInstalling(true);
    try {
      const result = await installAgentSkill(appId, source.trim());
      if (!result.ok) throw new Error(result.output);
      setSource("");
      setData(await listAgentSkills(appId));
      toast.success("Skill installed");
    } catch (cause) {
      reportFailure(cause);
    } finally {
      setInstalling(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">
          Skills ({(data ?? []).length})
        </h3>
        {canManage ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void reloadAgentSkills(appId).then(setData).catch(reportFailure);
            }}
          >
            <RefreshCw data-icon="inline-start" />
            Reload
          </Button>
        ) : null}
      </div>
      {canManage && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void install();
          }}
        >
          <Field>
            <FieldLabel htmlFor="skill-source">Skill source</FieldLabel>
            <Input
              id="skill-source"
              placeholder="SKILL.md URL or server path"
              maxLength={2048}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Skills install in the worker’s home directory and are available to
            other workspaces using it.
          </p>
          <Button
            type="submit"
            size="sm"
            className="self-start"
            disabled={installing || !source.trim()}
          >
            {installing ? "Installing…" : "Install skill"}
          </Button>
        </form>
      )}
      <StatusLine loading={loading} error={error} />
      <ul className="flex flex-col gap-1.5">
        {(data ?? []).map((skill) => (
          <li
            key={skill.name}
            className="rounded-lg border border-border p-2 text-sm"
          >
            <div className="flex items-center gap-2">
              <span className="font-mono font-medium">/{skill.name}</span>
              <span className="text-[10px] text-muted-foreground/70 uppercase">
                {skill.mode}
              </span>
            </div>
            {skill.description.length > 0 ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {skill.description}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SettingsTab({
  appId,
  canManage,
  onPermissionModeChange,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
  readonly onPermissionModeChange?:
    ((mode: PermissionMode) => void) | undefined;
}): ReactNode {
  const { data, loading, error, setData } = useCapability(
    appId,
    "settings",
    getAgentSettings,
  );
  const [saving, setSaving] = useState(false);

  const patch = (body: Parameters<typeof updateAgentSettings>[1]): void => {
    setSaving(true);
    updateAgentSettings(appId, body)
      .then((next) => {
        setData(next);
        onPermissionModeChange?.(next.permissionMode);
      })
      .catch((cause: unknown) =>
        toast.error(
          cause instanceof Error ? cause.message : "Failed to update settings",
        ),
      )
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusLine loading={loading} error={error} />
      {data !== undefined ? (
        <div className="flex flex-col gap-3">
          <Field>
            <FieldLabel className="text-xs text-muted-foreground">
              Permission mode
            </FieldLabel>
            <Select
              items={PERMISSION_MODES.map((mode) => ({
                value: mode,
                label: formatPermissionMode(mode),
              }))}
              value={data.permissionMode}
              disabled={!canManage || saving}
              onValueChange={(value) =>
                patch({
                  permissionMode:
                    PERMISSION_MODES.find((mode) => mode === value) ??
                    "DEFAULT",
                })
              }
            >
              <SelectTrigger aria-label="Permission mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PERMISSION_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {formatPermissionMode(mode)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {(
            [
              ["memoryEnabled", "Automatic memory"],
              ["hooksEnabled", "Run hooks"],
              ["shellEnabled", "Shell access"],
              ["sandboxEnabled", "Sandbox shell commands"],
              ["sandboxAutoAllow", "Auto-allow sandboxed commands"],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} orientation="horizontal">
              <Checkbox
                id={key}
                checked={data[key]}
                disabled={
                  !canManage ||
                  saving ||
                  (key === "sandboxAutoAllow" && !data.sandboxEnabled)
                }
                onCheckedChange={(checked) =>
                  patch({ [key]: checked === true })
                }
              />
              <FieldLabel htmlFor={key} className="text-sm font-normal">
                {label}
              </FieldLabel>
            </Field>
          ))}
          <p className="text-xs leading-relaxed text-muted-foreground">
            Shell access enables Bash and ! commands. Hooks and local MCP
            servers run separately with the worker’s permissions.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function SessionsTab({
  appId,
  canManage,
  onNewSession,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
  readonly onNewSession: () => void;
}): ReactNode {
  const { data, loading, error, reload } = useCapability(
    appId,
    "sessions",
    listAgentSessions,
  );
  const [resumingId, setResumingId] = useState<string>();

  const resume = async (sessionId: string): Promise<void> => {
    setResumingId(sessionId);
    try {
      await resumeAgentSession(appId, sessionId);
      reload();
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Unable to resume session",
      );
    } finally {
      setResumingId(undefined);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Sessions</h3>
        {canManage ? (
          <Button size="sm" variant="secondary" onClick={onNewSession}>
            <Plus data-icon="inline-start" />
            New
          </Button>
        ) : null}
      </div>
      <StatusLine loading={loading} error={error} />
      <ul className="flex flex-col gap-1.5">
        {(data ?? []).map((session) => (
          <li
            key={session.id}
            className="rounded-lg border border-border p-2 text-sm"
          >
            <div className="flex items-center gap-2">
              <span className="truncate font-mono text-xs">
                {session.id.slice(0, 8)}
              </span>
              <span className="text-[10px] text-muted-foreground/70 uppercase">
                {session.status.toLowerCase()}
              </span>
              {canManage ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  disabled={
                    resumingId !== undefined ||
                    session.status === "RUNNING" ||
                    session.status === "WAITING"
                  }
                  onClick={() => {
                    void resume(session.id);
                  }}
                >
                  {resumingId === session.id ? "Resuming…" : "Resume"}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MemoryTab({
  appId,
  canManage,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
}): ReactNode {
  const { data, loading, error, reload } = useCapability(
    appId,
    "memory",
    listAgentMemory,
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">
          Memory ({(data ?? []).length})
        </h3>
        {canManage && (data ?? []).length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void clearAgentMemory(appId).then(reload).catch(reportFailure);
            }}
          >
            <Trash2 data-icon="inline-start" />
            Clear
          </Button>
        ) : null}
      </div>
      <StatusLine loading={loading} error={error} />
      <ul className="flex flex-col gap-1.5">
        {(data ?? []).map((file) => (
          <li
            key={file.path}
            className="rounded-lg border border-border p-2 text-sm"
          >
            <div className="flex items-center gap-2">
              <span className="font-medium">{file.name}</span>
              <span className="text-[10px] text-muted-foreground/70 uppercase">
                {file.type}
              </span>
            </div>
            {file.description.length > 0 ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {file.description}
              </p>
            ) : null}
          </li>
        ))}
        {!loading && (data ?? []).length === 0 ? (
          <li className="text-sm text-muted-foreground">No memory files.</li>
        ) : null}
      </ul>
    </div>
  );
}

const emptyHook: Omit<AgentHook, "id"> = {
  event: "turn_end",
  command: "",
  matcher: null,
  enabled: true,
};

function HooksTab({
  appId,
  canManage,
}: {
  readonly appId: AppId;
  readonly canManage: boolean;
}): ReactNode {
  const { data, loading, error, reload } = useCapability(
    appId,
    "hooks",
    listHooks,
  );
  const [draft, setDraft] = useState<Omit<AgentHook, "id"> & { id?: string }>();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const { id, command, event, enabled, matcher } = draft;
      await saveHook(
        appId,
        {
          command: command.trim(),
          event,
          enabled,
          matcher: matcher?.trim() || null,
        },
        id,
      );
      setDraft(undefined);
      reload();
    } catch (cause) {
      reportFailure(cause);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Hooks</h3>
        {canManage && !draft && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setDraft(emptyHook)}
          >
            <Plus data-icon="inline-start" />
            Add
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Enable Run hooks in Settings to execute active hooks. Commands time out
        after 30 seconds.
      </p>
      <StatusLine loading={loading} error={error} />
      {canManage && draft && (
        <form
          className="flex flex-col gap-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field>
            <FieldLabel htmlFor="hook-event">Event</FieldLabel>
            <select
              id="hook-event"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={draft.event}
              onChange={(e) => {
                const event = hookEvents.find(
                  (value) => value === e.target.value,
                );
                if (event) setDraft({ ...draft, event });
              }}
            >
              {hookEvents.map((value) => (
                <option key={value} value={value}>
                  {value.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="hook-command">Command</FieldLabel>
            <Input
              id="hook-command"
              value={draft.command}
              maxLength={10000}
              onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="hook-matcher">Condition (optional)</FieldLabel>
            <Input
              id="hook-matcher"
              value={draft.matcher ?? ""}
              maxLength={512}
              onChange={(e) => setDraft({ ...draft, matcher: e.target.value })}
            />
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id="hook-active"
              checked={draft.enabled}
              onCheckedChange={(value) =>
                setDraft({ ...draft, enabled: value === true })
              }
            />
            <FieldLabel htmlFor="hook-active">Active</FieldLabel>
          </Field>
          <div className="flex gap-2">
            <Button
              size="sm"
              type="submit"
              disabled={saving || !draft.command.trim()}
            >
              Save hook
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => setDraft(undefined)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {data?.map((hook) => (
        <div key={hook.id} className="rounded-lg border p-3">
          <div className="flex items-center justify-between gap-1">
            <span className="font-medium">
              {hook.event.replaceAll("_", " ")}
            </span>
            {!hook.enabled && <Badge variant="secondary">Inactive</Badge>}
          </div>
          <code className="text-xs wrap-anywhere">{hook.command}</code>
          {canManage && !draft && (
            <div className="mt-2 flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setDraft(hook)}>
                Edit
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Delete hook"
                onClick={() => {
                  void deleteHook(appId, hook.id)
                    .then(reload)
                    .catch(reportFailure);
                }}
              >
                <Trash2 />
              </Button>
            </div>
          )}
        </div>
      ))}
      {!draft && data?.length === 0 && (
        <p className="text-muted-foreground">No hooks configured.</p>
      )}
    </div>
  );
}
