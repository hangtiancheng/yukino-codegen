type RedisShutdownClient = Readonly<{
  quit: () => Promise<unknown>;
}>;

type DatabaseShutdownClient = Readonly<{
  $disconnect: () => Promise<void>;
}>;

export type DefaultShutdownInput = Readonly<{
  database: DatabaseShutdownClient;
  redisClient?: RedisShutdownClient;
}>;

export const createDefaultShutdown =
  (input: DefaultShutdownInput): (() => Promise<void>) =>
  async () => {
    await Promise.all([input.redisClient?.quit(), input.database.$disconnect()]);
  };
