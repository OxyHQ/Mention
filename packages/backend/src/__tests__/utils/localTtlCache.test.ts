import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalTtlCache } from '../../utils/localTtlCache';

describe('LocalTtlCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('expires entries and evicts only the least recently used on overflow', () => {
    const cache = new LocalTtlCache<number>({ ttlMs: 1000, maxEntries: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // a is now the most recent
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(cache.get('a')).toBeUndefined();
  });

  it('shares one in-flight load, caches a fallback briefly and never caches a rejection', async () => {
    const cache = new LocalTtlCache<boolean>({ ttlMs: 10_000, negativeTtlMs: 100, maxEntries: 10 });
    const load = vi.fn().mockRejectedValue(new Error('429'));
    const fallback = () => false;

    const burst = await Promise.all([
      cache.getOrLoad('u', load, fallback),
      cache.getOrLoad('u', load, fallback),
    ]);
    expect(burst).toEqual([false, false]);
    expect(load).toHaveBeenCalledTimes(1);

    await cache.getOrLoad('u', load, fallback);
    expect(load).toHaveBeenCalledTimes(1); // negative answer is remembered
    vi.advanceTimersByTime(100);
    await cache.getOrLoad('u', load, fallback);
    expect(load).toHaveBeenCalledTimes(2);

    await expect(cache.getOrLoad('other', load)).rejects.toThrow('429');
    await expect(cache.getOrLoad('other', load)).rejects.toThrow('429');
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('serves an unexpired hint during one refresh but waits once the hard deadline passes', async () => {
    const cache = new LocalTtlCache<number>({ maxEntries: 2, ttlMs: 100, refreshAfterMs: 60 });
    cache.set('feed', 1);
    const fresh = Promise.withResolvers<number>();
    const load = vi.fn(() => fresh.promise);
    vi.advanceTimersByTime(59);
    expect(await cache.getOrLoad('feed', load)).toBe(1);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(await cache.getOrLoad('feed', load)).toBe(1);
    expect(await cache.getOrLoad('feed', load)).toBe(1);
    vi.advanceTimersByTime(40);
    expect(cache.get('feed')).toBeUndefined();
    const pending = cache.getOrLoad('feed', load);
    fresh.resolve(2);
    expect(await pending).toBe(2);
    expect(cache.get('feed')).toBe(2);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('backs off after refresh errors without extending the hard deadline', async () => {
    const cache = new LocalTtlCache<number>({
      maxEntries: 2,
      ttlMs: 100,
      refreshAfterMs: 60,
      negativeTtlMs: 50,
    });
    const load = vi.fn().mockRejectedValue(new Error('busy'));
    cache.set('feed', 1);
    vi.advanceTimersByTime(60);
    expect(await cache.getOrLoad('feed', load)).toBe(1);
    await vi.advanceTimersByTimeAsync(35);
    expect(await cache.getOrLoad('feed', load)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5);
    await expect(cache.getOrLoad('feed', load)).rejects.toThrow('busy');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not repopulate invalidated hints when an older refresh finishes', async () => {
    const cache = new LocalTtlCache<number>({ maxEntries: 2, ttlMs: 100, refreshAfterMs: 60 });
    cache.set('feed', 1);
    const fresh = Promise.withResolvers<number>();
    vi.advanceTimersByTime(60);
    expect(await cache.getOrLoad('feed', () => fresh.promise)).toBe(1);
    cache.delete('feed');
    expect(await cache.getOrLoad('feed', async () => 3)).toBe(3);
    fresh.resolve(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(cache.get('feed')).toBe(3);
  });
});
