import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";

export type PageTransitionProps = {
  readonly children: ReactNode;
};

export function PageTransition({ children }: PageTransitionProps): ReactNode {
  const { pathname } = useLocation();
  return (
    <div
      key={pathname}
      className="motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
    >
      {children}
    </div>
  );
}
