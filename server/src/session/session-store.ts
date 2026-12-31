import type { SessionPayload } from "./session.schema.js";

export type SessionStore = Readonly<{
  delete: (sessionId: string) => Promise<void>;
  get: (sessionId: string) => Promise<SessionPayload | undefined>;
  set: (sessionId: string, payload: SessionPayload) => Promise<void>;
}>;

export const createInMemorySessionStore = (): SessionStore => {
  const store = new Map<string, SessionPayload>();

  const isExpired = (payload: SessionPayload): boolean => payload.expiresAt <= Date.now();

  let sweepAt = 0;
  return {
    delete: async (sessionId) => {
      store.delete(sessionId);
      return Promise.resolve();
    },
    get: async (sessionId) => {
      const payload = store.get(sessionId);
      if (payload === undefined) {
        return Promise.resolve(undefined);
      }
      if (isExpired(payload)) {
        store.delete(sessionId);
        return Promise.resolve(undefined);
      }
      return Promise.resolve(payload);
    },
    set: async (sessionId, payload) => {
      if (Date.now() >= sweepAt) {
        for (const [key, session] of store) if (isExpired(session)) store.delete(key);
        sweepAt = Date.now() + 60000;
      }
      if (!isExpired(payload)) store.set(sessionId, payload);
      else store.delete(sessionId);
      return Promise.resolve();
    },
  };
};
