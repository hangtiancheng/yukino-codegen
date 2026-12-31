import { toast } from "sonner";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { cn } from "cn";
import { selectIsAdmin, useUserStore } from "@/shared/auth";
import { useMediaQuery } from "@/shared/lib";
import { type AppVo } from "@/shared/schemas";
import { buildPreviewFixPrompt } from "./build-error-context";
import { ChatPane } from "./chat-pane";
import { PreviewPane } from "./preview-pane";
import { PreviewProvider } from "./preview-provider";
import { useAgentSocket } from "./use-agent-socket";
import { isAgentBusy, useAgentTranscript } from "./use-agent-transcript";

export function AppChatWorkspace({ app }: { readonly app: AppVo }): ReactNode {
  const user = useUserStore((state) => state.user);
  const isAdmin = useUserStore(selectIsAdmin);

  const isOwner = app.userId === user?.id;
  const canManage = isAdmin || isOwner;

  const { state, dispatch } = useAgentTranscript();
  const socket = useAgentSocket({
    appId: app.id,
    enabled: canManage,
    sessionId: state.sessionId,
    lastSequence: state.lastSequence,
    dispatch,
  });
  const agentRunning = isAgentBusy(state.runtimeStatus);
  const compact = !useMediaQuery("(min-width: 900px)");
  const [showPreview, setShowPreview] = useState(false);

  const initialPromptSentRef = useRef(false);
  const runAgent = socket.run;
  useEffect(() => {
    if (initialPromptSentRef.current) return;
    if (!canManage) return;
    if (state.connectionState !== "connected") return;
    if (state.replaying || !state.replayComplete) return;
    if (state.runtimeStatus !== "idle") return;
    if (state.events.length > 0) return;
    if (runAgent(app.initPrompt)) initialPromptSentRef.current = true;
  }, [
    app.initPrompt,
    canManage,
    runAgent,
    state.connectionState,
    state.events.length,
    state.replayComplete,
    state.replaying,
    state.runtimeStatus,
  ]);

  const chat = (
    <ChatPane
      appId={app.id}
      state={state}
      canRun={canManage && !state.replaying}
      run={socket.run}
      abort={socket.abort}
      respondPermission={socket.respondPermission}
      respondQuestion={socket.respondQuestion}
      respondPlanApproval={socket.respondPlanApproval}
      rewind={socket.rewind}
      requestFileCompletions={socket.requestFileCompletions}
      uploadImage={socket.uploadImage}
      backgroundShells={socket.backgroundShells}
      dispatch={dispatch}
      className="h-full"
    />
  );
  const preview = (
    <PreviewPane
      className="h-full"
      canEdit={canManage}
      canFix={
        canManage && !state.replaying && state.connectionState === "connected"
      }
      onFixError={(error) => {
        const sent = socket.run(buildPreviewFixPrompt(error));
        if (!sent) toast.error("Unable to send the preview error");
        return sent;
      }}
    />
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:p-2.5">
      <PreviewProvider
        appId={app.id}
        enabled
        canEdit={canManage}
        agentRunning={agentRunning}
        filesRevision={state.filesRevision}
      >
        {!canManage ? (
          preview
        ) : compact ? (
          <>
            <div
              role="group"
              aria-label="Workspace view"
              className="grid shrink-0 grid-cols-2 rounded-xl bg-muted p-1 text-sm font-medium"
            >
              {["Chat", "Preview"].map((label, index) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={showPreview === (index === 1)}
                  className="min-h-10 rounded-lg text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-soft"
                  onClick={() => setShowPreview(index === 1)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className={cn("min-h-0 flex-1", showPreview && "hidden")}>
              {chat}
            </div>
            <div className={cn("min-h-0 flex-1", !showPreview && "hidden")}>
              {preview}
            </div>
          </>
        ) : (
          <Group orientation="horizontal" className="min-h-0 flex-1">
            <Panel defaultSize="42%" minSize="360px">
              {chat}
            </Panel>
            <Separator className="group flex h-full w-2 shrink-0 items-center justify-center outline-none">
              <span className="h-16 w-1 rounded-full bg-border transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary" />
            </Separator>
            <Panel defaultSize="58%" minSize="320px">
              {preview}
            </Panel>
          </Group>
        )}
      </PreviewProvider>
    </div>
  );
}
