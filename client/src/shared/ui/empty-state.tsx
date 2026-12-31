import { type ReactNode } from "react";
import { Sprout } from "lucide-react";
import { cn } from "cn";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ui/empty";

export type EmptyStateProps = {
  readonly title: string;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
};

export function EmptyState({
  title,
  description,
  action,
  className,
}: EmptyStateProps): ReactNode {
  return (
    <Empty
      className={cn(
        "border border-primary/25 bg-primary/[0.03] py-8",
        className,
      )}
    >
      <EmptyHeader className="gap-1.5">
        <EmptyMedia
          variant="icon"
          className="size-9 rounded-xl border border-primary/15 bg-background text-primary [&_svg]:size-4.5"
        >
          <Sprout />
        </EmptyMedia>
        <EmptyTitle className="text-[15px] font-semibold tracking-tight text-foreground">
          {title}
        </EmptyTitle>
        {description ? (
          <EmptyDescription className="text-[13px]">
            {description}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
