import { describe, expect, it } from 'vitest';
import {
  handleForLabel,
  handleLabelCandidate,
  handleLabelForUsername,
  handleOfHost,
  isValidHandleLabel,
} from '../../../connectors/atproto/pds/handles';

describe('handleLabelForUsername', () => {
  it('lower-cases and turns underscores into hyphens', () => {
    expect(handleLabelForUsername('Nate_Isern')).toBe('nate-isern');
    expect(handleLabelForUsername('a-b_c')).toBe('a-b-c');
    expect(handleLabelForUsername('42things')).toBe('42things');
  });

  it('refuses what cannot be a DNS label', () => {
    expect(handleLabelForUsername('')).toBeNull();
    expect(handleLabelForUsername('_edge')).toBeNull();
    expect(handleLabelForUsername('has.dot')).toBeNull();
    expect(handleLabelForUsername('x'.repeat(64))).toBeNull();
  });

  it('maps colliding usernames to the same label', () => {
    expect(handleLabelForUsername('a_b')).toBe(handleLabelForUsername('A-B'));
  });
});

describe('handleLabelCandidate', () => {
  it('tries the plain label, then numbered ones', () => {
    expect(handleLabelCandidate('a_b', 1)).toBe('a-b');
    expect(handleLabelCandidate('a_b', 2)).toBe('a-b-2');
    expect(handleLabelCandidate('a_b', 3)).toBe('a-b-3');
  });

  it('never gives out a reserved label, and never repeats a candidate', () => {
    expect(handleLabelCandidate('api', 1)).toBe('api-2');
    expect(handleLabelCandidate('api', 2)).toBe('api-3');
    expect(handleLabelCandidate('WWW', 1)).toBe('www-2');
    expect(handleLabelCandidate('auth', 1)).toBe('auth-2');
  });

  it('gives the official account its own name as the label', () => {
    expect(handleLabelCandidate('mention', 1)).toBe('mention');
    expect(handleLabelCandidate('Mention', 2)).toBe('mention-2');
  });

  it('keeps a numbered label within 63 characters', () => {
    const long = `${'a'.repeat(61)}-b`;
    const candidate = handleLabelCandidate(long, 12);
    expect(candidate).toBe(`${'a'.repeat(60)}-12`);
    expect(candidate && isValidHandleLabel(candidate)).toBe(true);
  });

  it('answers null for no label or a bad attempt', () => {
    expect(handleLabelCandidate('', 1)).toBeNull();
    expect(handleLabelCandidate('nate', 0)).toBeNull();
    expect(handleLabelCandidate('nate', 1.5)).toBeNull();
  });
});

describe('handleOfHost', () => {
  it('reads the handle of an account host', () => {
    expect(handleOfHost('nate.mention.earth')).toBe('nate.mention.earth');
    expect(handleOfHost('Nate.Mention.Earth:443')).toBe('nate.mention.earth');
    expect(handleOfHost('nate.mention.earth.')).toBe('nate.mention.earth');
    expect(handleForLabel('nate')).toBe('nate.mention.earth');
  });

  it('reads the official account host, which is not a reserved name', () => {
    expect(handleOfHost('mention.mention.earth')).toBe('mention.mention.earth');
  });

  it('leaves every other host alone', () => {
    expect(handleOfHost(undefined)).toBeNull();
    expect(handleOfHost('mention.earth')).toBeNull();
    expect(handleOfHost('api.mention.earth')).toBeNull();
    expect(handleOfHost('www.mention.earth')).toBeNull();
    expect(handleOfHost('auth.mention.earth')).toBeNull();
    expect(handleOfHost('a.b.mention.earth')).toBeNull();
    expect(handleOfHost('nate.mention.org')).toBeNull();
    expect(handleOfHost('evilmention.earth')).toBeNull();
  });
});
