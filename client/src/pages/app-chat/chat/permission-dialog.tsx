import { ShieldQuestion } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "cn";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui";
import type {
  AgentPermissionRequest,
  JsonValue,
} from "../use-agent-transcript";
import type { PermissionDecision } from "../use-agent-socket";

export type PermissionDialogProps = {
  readonly request: AgentPermissionRequest | undefined;
  readonly onDecision: (
    interactionId: string,
    decision: PermissionDecision,
  ) => void;
};

function formatArgs(args: JsonValue): string {
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

export function PermissionDialog({
  request,
  onDecision,
}: PermissionDialogProps): ReactNode {
  const args = request === undefined ? "" : formatArgs(request.args);
  return (
    <Dialog open={request !== undefined}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        {request === undefined ? null : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ShieldQuestion
                  className="size-5 text-primary"
                  aria-hidden="true"
                />
                Permission required
              </DialogTitle>
              <DialogDescription>
                The agent wants to run{" "}
                <span className="font-mono font-medium text-foreground">
                  {request.toolName}
                </span>
                {request.description !== undefined &&
                request.description.length > 0
                  ? `: ${request.description}`
                  : "."}
              </DialogDescription>
            </DialogHeader>
            {request.reason !== undefined && request.reason.length > 0 ? (
              <p className="text-xs text-muted-foreground italic">
                {request.reason}
              </p>
            ) : null}
            {args !== "{}" && args.length > 0 ? (
              <pre className="max-h-52 overflow-auto rounded-lg border border-border bg-muted/40 p-2.5 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                {args}
              </pre>
            ) : null}
            <DialogFooter className="flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => onDecision(request.interactionId, "deny")}
              >
                Deny
              </Button>
              <Button
                variant="secondary"
                onClick={() => onDecision(request.interactionId, "allow")}
              >
                Allow once
              </Button>
              <Button
                onClick={() => onDecision(request.interactionId, "allowAlways")}
              >
                Always allow
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export type QuestionDialogProps = {
  readonly request:
    import("../use-agent-transcript").AgentQuestionRequest | undefined;
  readonly onSubmit: (
    interactionId: string,
    answers: Record<string, string | string[]>,
  ) => void;
};

export function AgentQuestionDialog({
  request,
  onSubmit,
}: QuestionDialogProps): ReactNode {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});

  if (request === undefined) return null;

  const toggle = (question: string, label: string, multi: boolean): void => {
    setAnswers((current) => {
      const existing = current[question] ?? [];
      if (multi) {
        const next = existing.includes(label)
          ? existing.filter((item) => item !== label)
          : [...existing, label];
        return { ...current, [question]: next };
      }
      return { ...current, [question]: [label] };
    });
  };

  const allAnswered = request.questions.every(
    (question) => (answers[question.question] ?? []).length > 0,
  );

  const submit = (): void => {
    const payload: Record<string, string | string[]> = {};
    for (const question of request.questions) {
      const selected = answers[question.question] ?? [];
      payload[question.question] = question.multiSelect
        ? selected
        : (selected[0] ?? "");
    }
    onSubmit(request.interactionId, payload);
    setAnswers({});
  };

  return (
    <Dialog open>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>The agent has a question</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto">
          <div className="flex flex-col gap-5">
            {request.questions.map((question, questionIndex) => {
              const selected = answers[question.question] ?? [];
              return (
                <fieldset key={questionIndex} className="flex flex-col gap-2">
                  <p className="text-sm font-medium">{question.question}</p>
                  <div className="flex flex-col gap-1.5">
                    {question.options.map((option, optionIndex) => {
                      const active = selected.includes(option.label);
                      return (
                        <button
                          key={optionIndex}
                          type="button"
                          onClick={() =>
                            toggle(
                              question.question,
                              option.label,
                              question.multiSelect,
                            )
                          }
                          className={cn(
                            "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                            active
                              ? "border-primary bg-primary/10"
                              : "border-border hover:bg-accent/40",
                          )}
                        >
                          <span className="font-medium">{option.label}</span>
                          {option.description !== undefined &&
                          option.description.length > 0 ? (
                            <span className="text-xs text-muted-foreground">
                              {option.description}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  {question.allowCustomAnswer && (
                    <input
                      aria-label="Custom answer"
                      className="rounded border p-2"
                      placeholder="Other answer"
                      value={
                        selected.find(
                          (item) =>
                            !question.options.some(
                              (option) => option.label === item,
                            ),
                        ) ?? ""
                      }
                      onChange={(event) => {
                        const text = event.currentTarget.value;
                        const choices = question.multiSelect
                          ? selected.filter((item) =>
                              question.options.some(
                                (option) => option.label === item,
                              ),
                            )
                          : [];
                        setAnswers((current) => ({
                          ...current,
                          [question.question]: text.trim()
                            ? [...choices, text]
                            : choices,
                        }));
                      }}
                    />
                  )}
                </fieldset>
              );
            })}
          </div>
        </div>
        <DialogFooter>
          <Button
            onClick={() => {
              onSubmit(request.interactionId, {});
              setAnswers({});
            }}
          >
            Cancel
          </Button>
          <Button disabled={!allAnswered} onClick={submit}>
            Submit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
