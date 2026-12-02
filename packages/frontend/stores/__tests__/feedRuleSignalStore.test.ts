import {
  FeedRuleSignal,
  FeedRuleSignal$changed,
} from '@/Sources/MentionFeedRules/FeedRuleSignal.bloom';
import { createFeedRuleSignal } from '../feedRuleSignal';

/**
 * `createFeedRuleSignal` is the TS facade over `FeedRuleSignal.bloom`. The rule owners'
 * own suites (byline, reader languages, ranking) prove what each one invalidates; this
 * one pins the signal itself, which all three share: the inclusive stamp, the
 * synchronous tell, and signals that do not hear each other.
 */

const NOW = 1_700_000_000_000;

describe('a feed rule signal', () => {
  // Bloom's `Date.now` reads `new Date()`, so the test moves the system clock.
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('before any change, calls only a read stamped 0 stale', () => {
    const signal = createFeedRuleSignal();
    expect(signal.isStale(0)).toBe(true);
    expect(signal.isStale(1)).toBe(false);
  });

  it('calls a read made no later than the change stale, and a later one fresh', () => {
    const signal = createFeedRuleSignal();
    signal.notify();
    expect(signal.isStale(NOW - 1)).toBe(true);
    expect(signal.isStale(NOW)).toBe(true);
    expect(signal.isStale(NOW + 1)).toBe(false);
  });

  it('tells a subscribed feed at once, every time, even twice in one millisecond', () => {
    const signal = createFeedRuleSignal();
    const listener = jest.fn();
    signal.subscribe(listener);
    signal.notify();
    expect(listener).toHaveBeenCalledTimes(1);
    signal.notify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stops telling a feed that unsubscribed', () => {
    const signal = createFeedRuleSignal();
    const listener = jest.fn();
    const unsubscribe = signal.subscribe(listener);
    unsubscribe();
    signal.notify();
    expect(listener).not.toHaveBeenCalled();
  });

  it('forgets the change on reset but keeps its subscribers', () => {
    const signal = createFeedRuleSignal();
    const listener = jest.fn();
    signal.subscribe(listener);
    signal.notify();
    signal.reset();
    expect(signal.isStale(NOW - 1)).toBe(false);
    signal.notify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps each signal to itself', () => {
    const byline = createFeedRuleSignal();
    const languages = createFeedRuleSignal();
    const listener = jest.fn();
    languages.subscribe(listener);
    byline.notify();
    expect(listener).not.toHaveBeenCalled();
    expect(languages.isStale(NOW)).toBe(false);
  });

  it('is the Bloom class underneath: its own change moves generation and the stamp', () => {
    const signal = new FeedRuleSignal();
    FeedRuleSignal$changed(signal);
    FeedRuleSignal$changed(signal);
    expect(signal.generation).toBe(2);
    expect(signal.changedAt).toBe(NOW);
  });
});
