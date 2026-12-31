export type RateLimitStore = Readonly<{
  increment: (key: string, windowSeconds: number) => Promise<number>;
}>;

export const createInMemoryRateLimitStore = (): RateLimitStore => {
  const values = new Map<string, { count: number; expiresAt: number }>();
  let sweepAt = 0;
  return {
    increment: async (key, windowSeconds) => {
      const now = Date.now();
      if (now >= sweepAt) {
        for (const [id, entry] of values) if (entry.expiresAt <= now) values.delete(id);
        sweepAt = now + 60000;
      }
      const current = values.get(key);
      if (!current || current.expiresAt <= now) {
        values.set(key, { count: 1, expiresAt: now + windowSeconds * 1000 });
        return 1;
      }
      return ++current.count;
    },
  };
};

export type RedisRateLimitClient = Readonly<{
  eval: (script: string, keyCount: number, key: string, seconds: number) => Promise<unknown>;
}>;

const incrementScript = `
local count = redis.call("INCR", KEYS[1])
if count == 1 or redis.call("TTL", KEYS[1]) < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return count`;

export const createRedisRateLimitStore = (client: RedisRateLimitClient): RateLimitStore => ({
  increment: async (key, windowSeconds) => {
    const count = await client.eval(incrementScript, 1, key, windowSeconds);
    if (typeof count !== "number") throw new Error("Unexpected rate limit response");
    return count;
  },
});
