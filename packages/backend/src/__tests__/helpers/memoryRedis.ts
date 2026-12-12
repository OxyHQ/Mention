/**
 * An in-memory stand-in for the Redis commands a suite needs to observe: strings
 * with expiry (by `Date.now()`, so a faked clock moves it) and sorted sets. The
 * suite runs without Redis, where every real command is skipped.
 */
export function createMemoryRedis() {
  const strings = new Map<string, { value: string; expiresAt: number }>();
  const sets = new Map<string, Map<string, number>>();
  const setExpiry = new Map<string, number>();

  const read = (key: string): string | null => {
    const entry = strings.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      strings.delete(key);
      return null;
    }
    return entry.value;
  };
  const bound = (value: number | string): number =>
    value === '-inf'
      ? Number.NEGATIVE_INFINITY
      : value === '+inf'
        ? Number.POSITIVE_INFINITY
        : Number(value);
  const zSet = (key: string) => {
    if ((setExpiry.get(key) ?? Number.POSITIVE_INFINITY) <= Date.now()) {
      sets.delete(key);
      setExpiry.delete(key);
    }
    const existing = sets.get(key);
    if (existing) return existing;
    const created = new Map<string, number>();
    sets.set(key, created);
    return created;
  };
  const inRange = (key: string, min: number | string, max: number | string) =>
    [...zSet(key)]
      .filter(([, score]) => score >= bound(min) && score <= bound(max))
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member);

  const client = {
    isReady: true,
    clear() {
      strings.clear();
      sets.clear();
      setExpiry.clear();
    },
    async get(key: string) {
      return read(key);
    },
    async mGet(keys: string[]) {
      return keys.map(read);
    },
    async setEx(key: string, ttlSeconds: number, value: string) {
      strings.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1_000 });
      return 'OK';
    },
    async set(
      key: string,
      value: string,
      options?: { condition?: 'NX'; expiration?: { type: 'PX' | 'EX'; value: number } },
    ) {
      if (options?.condition === 'NX' && read(key) !== null) return null;
      const ttl = options?.expiration?.value;
      const ms = options?.expiration?.type === 'EX' ? 1_000 : 1;
      strings.set(key, {
        value,
        expiresAt: ttl === undefined ? Number.POSITIVE_INFINITY : Date.now() + ttl * ms,
      });
      return 'OK';
    },
    /**
     * Runs the queued commands in order, as a pipeline. There is no `exec`: a
     * `MULTI` on the shared client is refused (`utils/redisHelpers.ts`).
     */
    multi() {
      const queued: Array<() => Promise<unknown>> = [];
      const pipeline = {
        set(...args: Parameters<typeof client.set>) {
          queued.push(() => client.set(...args));
          return pipeline;
        },
        incr(key: string) {
          queued.push(() => client.incr(key));
          return pipeline;
        },
        zAdd(key: string, member: { score: number; value: string }) {
          queued.push(() => client.zAdd(key, member));
          return pipeline;
        },
        zRemRangeByScore(key: string, min: number | string, max: number | string) {
          queued.push(() => client.zRemRangeByScore(key, min, max));
          return pipeline;
        },
        expire(key: string, ttlSeconds: number) {
          queued.push(() => client.expire(key, ttlSeconds));
          return pipeline;
        },
        async execAsPipeline() {
          const replies: unknown[] = [];
          for (const command of queued) replies.push(await command());
          return replies;
        },
      };
      return pipeline;
    },
    /** Every stored key, expired ones left out. */
    keys() {
      return [...strings.keys()].filter((key) => read(key) !== null);
    },
    async del(keys: string | string[]) {
      for (const key of [keys].flat()) strings.delete(key);
      return 1;
    },
    async incr(key: string) {
      const next = Number(read(key) ?? 0) + 1;
      const expiresAt = strings.get(key)?.expiresAt ?? Number.POSITIVE_INFINITY;
      strings.set(key, { value: String(next), expiresAt });
      return next;
    },
    async expire(key: string, ttlSeconds: number) {
      const expiresAt = Date.now() + ttlSeconds * 1_000;
      const entry = strings.get(key);
      if (entry) entry.expiresAt = expiresAt;
      if (sets.has(key)) setExpiry.set(key, expiresAt);
      return 1;
    },
    async zAdd(key: string, member: { score: number; value: string }) {
      zSet(key).set(member.value, member.score);
      return 1;
    },
    async zRem(key: string, member: string) {
      return zSet(key).delete(member) ? 1 : 0;
    },
    async zRangeByScore(key: string, min: number | string, max: number | string) {
      return inRange(key, min, max);
    },
    async zRemRangeByScore(key: string, min: number | string, max: number | string) {
      const members = inRange(key, min, max);
      for (const member of members) zSet(key).delete(member);
      return members.length;
    },
  };
  return client;
}
