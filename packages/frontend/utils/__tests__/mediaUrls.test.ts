import { OXY_CLOUD_URL } from '@oxy.so/core';
import { proxyExternalUrl, videoPosterUrl } from '../mediaUrls';

jest.mock('@/config', () => ({
  API_URL: 'https://api.mention.test',
  OXY_BASE_URL: 'https://api.oxy.test',
  CLARITY_API_URL: 'https://api.clarity.test',
}));

const API = 'https://api.mention.test';
const remote = 'https://video.example/clip.mp4';
const proxied = `${API}/media/proxy?url=${encodeURIComponent(remote)}`;
const publicVideo = `${OXY_CLOUD_URL}/file-1`;

describe('proxyExternalUrl', () => {
  it('routes a remote URL through the media proxy and leaves ours and non-http alone', () => {
    expect(proxyExternalUrl(remote)).toBe(proxied);
    expect(proxyExternalUrl(proxied)).toBe(proxied);
    expect(proxyExternalUrl('https://api.oxy.test/assets/1')).toBe('https://api.oxy.test/assets/1');
    expect(proxyExternalUrl('https://api.clarity.test/images/documents/1/v')).toBe(
      'https://api.clarity.test/images/documents/1/v',
    );
    expect(proxyExternalUrl('https://elsewhere.example/media/proxy?url=x')).toBe(
      'https://elsewhere.example/media/proxy?url=x',
    );
    expect(proxyExternalUrl('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(proxyExternalUrl('not a url')).toBe('not a url');
  });

  it('uses the Oxy CDN directly for originals, variants and signed addresses', () => {
    expect(proxyExternalUrl(publicVideo)).toBe(publicVideo);
    const hls = `${publicVideo}?variant=hls_master&revision=2026-12-04T07%3A00%3A00.000Z`;
    expect(proxyExternalUrl(hls)).toBe(hls);
    const signed = `${publicVideo}?token=abc`;
    expect(proxyExternalUrl(signed)).toBe(signed);
    const lookalike = 'https://cloud.oxy.so.example/file-1';
    expect(proxyExternalUrl(lookalike)).toBe(
      `${API}/media/proxy?url=${encodeURIComponent(lookalike)}`,
    );
  });
});

describe('videoPosterUrl', () => {
  const poster = `${API}/media/poster?url=${encodeURIComponent(remote)}`;
  const oxyServices = {
    assets: {
      renderUrl: jest.fn(() => 'https://cdn.oxy.test/thumb'),
      publicUrl: jest.fn(
        (id: string, variant?: string) =>
          `${OXY_CLOUD_URL}/${encodeURIComponent(id)}${variant ? `?variant=${variant}` : ''}`,
      ),
    },
  };

  it('frame-grabs a remote video, unwrapping our proxy, and asks Oxy for its own', () => {
    expect(videoPosterUrl(remote)).toBe(poster);
    expect(videoPosterUrl(proxied)).toBe(poster);
    expect(videoPosterUrl(`${API}/media/proxy`)).toBeUndefined();
    expect(videoPosterUrl(`${API}/videos/1.mp4`)).toBeUndefined();
    expect(videoPosterUrl('file-1', oxyServices as never)).toBe('https://cdn.oxy.test/thumb');
    expect(oxyServices.assets.renderUrl).toHaveBeenCalledWith('file-1', 'thumb');
    expect(videoPosterUrl('file-1')).toBeUndefined();
    expect(videoPosterUrl('')).toBeUndefined();
  });

  it('uses an Oxy variant for an exact public original, even from an old proxy URL', () => {
    const publicPoster = `${publicVideo}?variant=thumb`;
    const wrapped = `${API}/media/proxy?url=${encodeURIComponent(publicVideo)}`;
    expect(videoPosterUrl(publicVideo, oxyServices as never)).toBe(publicPoster);
    expect(videoPosterUrl(wrapped, oxyServices as never)).toBe(publicPoster);
    expect(videoPosterUrl(publicVideo)).toBeUndefined();
    expect(videoPosterUrl(`${publicVideo}?token=abc`, oxyServices as never)).toBeUndefined();
    expect(
      videoPosterUrl(`${OXY_CLOUD_URL}/variants/video/original.mp4`, oxyServices as never),
    ).toBeUndefined();
  });

  it('ignores malformed video URLs and proxy entries for non-HTTP sources', () => {
    expect(videoPosterUrl('https://')).toBeUndefined();
    const nonHttp = `${API}/media/proxy?url=${encodeURIComponent('data:video/mp4;base64,AA')}`;
    expect(videoPosterUrl(nonHttp)).toBeUndefined();
  });
});
