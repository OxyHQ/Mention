/**
 * An in-memory stand-in for the Redis commands a suite needs to observe: strings
 * with expiry (by `Date.now()`, so a faked clock moves it) and sorted sets. The
 * suite runs without Redis, where every real command is skipped.
 */
export function createMemoryRedis() {
  const strings = new Map<string, { value: string; expiresAt: number }>();
  const sets = new Map<string, Map<string, number>>();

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
      const entry = strings.get(key);
      if (entry) entry.expiresAt = Date.now() + ttlSeconds * 1_000;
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
