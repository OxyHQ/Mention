import { describe, expect, it } from 'vitest';
import { hasUrlExpired, urlExpiresAt } from '../../connectors/shared/urlExpiry';

describe('when a signed media URL stops working', () => {
  it("reads Meta's hexadecimal oe (Threads, Instagram, Facebook)", () => {
    const url =
      'https://scontent-sea5-1.cdninstagram.com/v/t51.82787-15/921545511_n.jpg?stp=dst-jpg_e35&_nc_ht=scontent-sea5-1.cdninstagram.com&oh=00_AQS3&oe=6B0A5173';
    expect(urlExpiresAt(url)?.toISOString()).toBe('2026-11-28T03:58:43.000Z');
    expect(hasUrlExpired(url, new Date('2026-12-12T00:00:00Z'))).toBe(true);
    expect(hasUrlExpired(url, new Date('2026-11-27T00:00:00Z'))).toBe(false);
  });

  it('reads CloudFront Expires, S3 and GCS signed lifetimes and an Azure SAS end', () => {
    expect(urlExpiresAt('https://d1.cloudfront.net/a.jpg?Expires=1800000000&Signature=x')).toEqual(
      new Date(1_800_000_000_000),
    );
    expect(
      urlExpiresAt(
        'https://b.s3.amazonaws.com/a.jpg?X-Amz-Date=20261201T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x',
      ),
    ).toEqual(new Date('2026-12-01T01:00:00Z'));
    expect(
      urlExpiresAt(
        'https://storage.googleapis.com/b/a.jpg?X-Goog-Date=20261201T000000Z&X-Goog-Expires=60',
      ),
    ).toEqual(new Date('2026-12-01T00:01:00Z'));
    expect(
      urlExpiresAt('https://a.blob.core.windows.net/c/a.jpg?se=2026-12-01T00:00:00Z&sig=x'),
    ).toEqual(new Date('2026-12-01T00:00:00Z'));
  });

  it('says nothing for a URL that states no time, or one it cannot read', () => {
    expect(urlExpiresAt('https://files.mastodon.social/media/a.png')).toBeUndefined();
    expect(urlExpiresAt('https://cdn.example/a.jpg?token=abc')).toBeUndefined();
    expect(urlExpiresAt('https://cdn.example/a.jpg?oe=not-hex')).toBeUndefined();
    expect(urlExpiresAt('not a url')).toBeUndefined();
    expect(hasUrlExpired('https://files.mastodon.social/media/a.png')).toBe(false);
  });
});
