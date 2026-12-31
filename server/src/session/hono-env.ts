import type { SessionUser } from "./session.schema.js";

export type AuthVariables = {
  sessionId: string;
  refreshSession: () => Promise<SessionUser | undefined>;
  user: SessionUser;
};

export type AppHonoEnv = {
  Variables: Partial<AuthVariables>;
};
