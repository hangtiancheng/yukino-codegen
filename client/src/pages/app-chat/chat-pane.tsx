import { AlertTriangle, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "cn";
import type { AppId, VisualEditorElementInfo } from "@/shared/schemas";
import { Button } from "@/shared/ui";
import { AgentComposer } from "./chat/agent-composer";
import { ActivityPanel } from "./chat/activity-panel";
import { ModelPicker, ThinkingPicker } from "./chat/agent-pickers";
import { AgentStatusBar } from "./chat/agent-status-bar";
import { AgentTranscriptView } from "./chat/agent-transcript-view";
import { CapabilityDrawer } from "./chat/capability-drawer";
import {
  AgentQuestionDialog,
  PermissionDialog,
} from "./chat/permission-dialog";
import { PlanApprovalDialog } from "./chat/plan-approval-dialog";
import { RewindDialog } from "./chat/rewind-dialog";
import { usePreview } from "./preview-context";
import type {
  AgentRunOptions,
  PermissionDecision,
  QuestionAnswers,
} from "./use-agent-socket";
import type {
  AgentTranscriptAction,
  AgentTranscriptState,
} from "./use-agent-transcript";
import { isAgentBusy } from "./use-agent-transcript";

export type ChatPaneProps = {
  readonly appId: AppId;
  readonly state: AgentTranscriptState;
  readonly canRun: boolean;
  readonly run: (input: string, options?: AgentRunOptions) => boolean;
  readonly abort: () => boolean;
  readonly respondPermission: (
    interactionId: string,
    decision: PermissionDecision,
  ) => boolean;
  readonly respondQuestion: (
    interactionId: string,
    answers: QuestionAnswers,
  ) => boolean;
  readonly respondPlanApproval: (
    approvalId: string,
    choice: "yolo" | "manual" | "feedback",
    feedback?: string,
  ) => boolean;
  readonly rewind: (
    sha: string,
    action: "code_and_conversation" | "conversation_only" | "code_only",
  ) => boolean;
  readonly requestFileCompletions: (
    requestId: string,
    query: string,
  ) => boolean;
  readonly uploadImage: (
    clientId: string,
    name: string,
    dataBase64: string,
  ) => boolean;
  readonly backgroundShells: () => boolean;
  readonly dispatch: React.Dispatch<AgentTranscriptAction>;
  readonly className?: string;
};

function elementLabel(element: VisualEditorElementInfo): string {
  const id = element.id.length > 0 ? `#${element.id}` : "";
  return `${element.tagName.toLowerCase()}${id} · ${element.selector}`;
}

export function ChatPane({
  appId,
  state,
  canRun,
  run,
  abort,
  respondPermission,
  respondQuestion,
  respondPlanApproval,
  rewind,
  requestFileCompletions,
  uploadImage,
  backgroundShells,
  dispatch,
  className,
}: ChatPaneProps): ReactNode {
  const preview = usePreview();
  const [input, setInput] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const busy = isAgentBusy(state.runtimeStatus);
  const connected = state.connectionState === "connected";
  const lastCommand = state.commandResults.at(-1);

  const handleSend = (): void => {
    const text = input.trim();
    // While a turn runs the message becomes steering (Remote parity), so the
    // busy guard only applies to the attached visual selection below.
    if (text.length === 0 || !canRun || !connected) {
      return;
    }
    const selected = preview.selectedElement;
    const ok = run(
      text,
      selected === undefined || busy ? {} : { selectedElement: selected },
    );
    if (ok) {
      setInput("");
      if (!busy) preview.clearSelection();
    } else {
      toast.error("Unable to reach the agent");
    }
  };

  const handlePermission = (
    interactionId: string,
    decision: PermissionDecision,
  ): void => {
    if (!respondPermission(interactionId, decision)) {
      toast.error("Unable to send the permission response");
    }
  };

  const handleQuestion = (
    interactionId: string,
    answers: QuestionAnswers,
  ): void => {
    if (!respondQuestion(interactionId, answers)) {
      toast.error("Unable to send the answer");
    }
  };

  // Ctrl+B parity: background running foreground agent shells.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        backgroundShells();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [backgroundShells]);

  const agentCount =
    state.activity.subagents.filter((agent) => agent.status === "running")
      .length +
    state.activity.tasks.filter((task) => task.status === "running").length +
    state.activity.teammates.length;

  return (
    <section
      className={cn(
        "@container",
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-soft",
        className,
      )}
    >
      <AgentStatusBar
        connectionState={state.connectionState}
        runtimeStatus={state.runtimeStatus}
        permissionMode={state.permissionMode}
        readOnly={state.readOnly || !canRun}
        onOpenCapabilities={() => setDrawerOpen(true)}
        model={state.model}
        thinkingLevel={state.thinkingLevel}
        usage={state.usage}
        agentCount={agentCount}
        onOpenActivity={() => setActivityOpen((open) => !open)}
      />
      {activityOpen ? (
        <div className="max-h-64 shrink-0 overflow-hidden border-b border-border/70">
          <ActivityPanel
            activity={state.activity}
            onClose={() => setActivityOpen(false)}
          />
        </div>
      ) : null}
      <AgentTranscriptView
        events={state.events}
        streamingText={state.streamingText}
        thinkingText={state.thinkingText}
        runtimeStatus={state.runtimeStatus}
        replaying={state.replaying}
      />
      {lastCommand !== undefined ? (
        <div className="border-t border-border/70 bg-muted/20 px-3 py-1.5 text-xs">
          <span className="font-mono font-medium">/{lastCommand.command}</span>
          {lastCommand.error !== undefined ? (
            <span className="ml-2 text-destructive">{lastCommand.error}</span>
          ) : lastCommand.result !== undefined ? (
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground">
              {JSON.stringify(lastCommand.result, null, 2)}
            </pre>
          ) : (
            <span className="ml-2 text-muted-foreground">ok</span>
          )}
        </div>
      ) : null}
      {state.errors.length > 0 ? (
        <div className="space-y-1 border-t border-border/70 px-3 py-1.5">
          {state.errors.slice(-3).map((error) => (
            <div
              key={error.id}
              className="flex items-center gap-2 text-xs text-destructive"
            >
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{error.message}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() =>
                  dispatch({ type: "dismiss_error", id: error.id })
                }
                aria-label="Dismiss error"
              >
                <X />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="border-t border-border/70 p-2.5">
        <AgentComposer
          value={input}
          onChange={setInput}
          onSend={handleSend}
          onAbort={() => {
            if (!abort())
              toast.error(
                "Could not send Stop. Check your connection and try again.",
              );
          }}
          candidates={state.candidates}
          running={busy}
          readOnly={!canRun || state.readOnly}
          connected={connected}
          selectedElementLabel={
            preview.selectedElement === undefined
              ? undefined
              : elementLabel(preview.selectedElement)
          }
          onClearSelectedElement={preview.clearSelection}
          history={state.history}
          steering={state.steering}
          followUps={state.followUps}
          fileMatches={state.fileMatches}
          imageResults={state.imageResults}
          onRequestFileCompletions={requestFileCompletions}
          onUploadImage={uploadImage}
          onConsumeImageResult={(clientId) =>
            dispatch({ type: "consume_image_result", clientId })
          }
        />
      </div>
      <PermissionDialog
        request={state.pendingPermission}
        onDecision={handlePermission}
      />
      <AgentQuestionDialog
        request={state.pendingQuestion}
        onSubmit={handleQuestion}
      />
      <PlanApprovalDialog
        request={state.planApproval}
        onChoose={(choice, feedback) => {
          dispatch({ type: "close_plan_approval" });
          if (
            !state.planApproval ||
            !respondPlanApproval(
              state.planApproval.approvalId,
              choice,
              feedback,
            )
          ) {
            toast.error("Unable to send the plan decision");
          }
        }}
      />
      <ModelPicker
        state={state.modelPicker}
        onSelect={(model) => {
          dispatch({ type: "close_model_picker" });
          run(`/model ${model}`);
        }}
        onClose={() => dispatch({ type: "close_model_picker" })}
      />
      <ThinkingPicker
        form={state.thinkingPicker}
        onSelect={(level) => {
          dispatch({ type: "close_thinking_picker" });
          run(`/thinking ${level}`);
        }}
        onClose={() => dispatch({ type: "close_thinking_picker" })}
      />
      <RewindDialog
        snapshots={state.rewindPicker}
        onAction={(sha, action) => {
          dispatch({ type: "close_rewind_picker" });
          if (!rewind(sha, action)) {
            toast.error("Unable to send the rewind action");
          }
        }}
        onClose={() => dispatch({ type: "close_rewind_picker" })}
      />
      <CapabilityDrawer
        appId={appId}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        canManage={canRun}
        onNewSession={() => {
          run("/clear");
          setDrawerOpen(false);
        }}
        onPermissionModeChange={(mode) =>
          dispatch({ type: "permission_mode", permissionMode: mode })
        }
      />
    </section>
  );
}
