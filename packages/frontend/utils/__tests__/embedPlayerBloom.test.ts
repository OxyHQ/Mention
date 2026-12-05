import { itemEmbed } from '@/Sources/MentionPost/PostEmbed.bloom';
import { parseEmbedPlayerFromUrl } from '../embedPlayer';

// PostItem's embed card reads an address in Bloom (MentionPost/PostEmbed.bloom); it must read every one
// as `parseEmbedPlayerFromUrl` does: the same provider, kind, player address and flags, or none.
const URLS: string[] = [
  // YouTube
  'https://youtu.be/dQw4w9WgXcQ',
  'https://youtu.be/dQw4w9WgXcQ?t=42s',
  'https://youtu.be/dQw4w9WgXcQ?t=90',
  'https://youtu.be/',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m2s',
  'https://youtube.com/watch?v=abc',
  'https://m.youtube.com/watch?v=abc',
  'https://music.youtube.com/watch?v=abc',
  'https://www.youtube.com/shorts/abc123',
  'https://www.youtube.com/live/abc123',
  'https://www.youtube.com/channel/UC123',
  'https://WWW.YouTube.com/watch?v=Case',
  // Twitch
  'https://www.twitch.tv/somechannel',
  'https://twitch.tv/videos/12345',
  'https://m.twitch.tv/somechannel/clip/FunnyClip',
  'https://www.twitch.tv/',
  // Spotify
  'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
  'https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3',
  'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
  'https://open.spotify.com/episode/abc',
  'https://open.spotify.com/show/abc',
  'https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC',
  'https://open.spotify.com/artist/abc',
  'https://open.spotify.com/track',
  // SoundCloud
  'https://soundcloud.com/artist/track-name',
  'https://www.soundcloud.com/artist/sets/an-album',
  'https://soundcloud.com/artist/sets',
  'https://soundcloud.com/artist',
  // Apple Music
  'https://music.apple.com/us/album/some-album/123456',
  'https://music.apple.com/us/album/some-album/123456?i=789',
  'https://music.apple.com/us/playlist/some-list/pl.abc',
  'https://music.apple.com/us/song/some-song/555',
  'https://music.apple.com/us/artist/someone/1',
  'https://music.apple.com/us/album/some-album',
  // Vimeo
  'https://vimeo.com/76979871',
  'https://www.vimeo.com/76979871',
  'https://vimeo.com/',
  // GIPHY
  'https://giphy.com/gifs/cat-funny-abc123XYZ',
  'https://www.giphy.com/gifs/abc123',
  'https://giphy.com/stickers/abc',
  'https://media.giphy.com/media/abc123/giphy.gif',
  'https://media2.giphy.com/media/v1.tracking/abc123/giphy.webp',
  'https://media4.giphy.com/media/abc123/200w.MP4',
  'https://media5.giphy.com/media/abc123/giphy.gif',
  'https://media.giphy.com/media/abc123/notagif.png',
  'https://i.giphy.com/media/abc123.webp',
  'https://i.giphy.com/abc123.gif',
  'https://i.giphy.com/',
  // Flickr
  'https://www.flickr.com/photos/someone/albums/72157720000000000',
  'https://www.flickr.com/photos/someone/albums/72157720000000000/',
  'https://flickr.com/groups/1234@N22/pool',
  'https://www.flickr.com/photos/someone/1234',
  'https://flic.kr/s/aHsmYzuL5C',
  'https://flic.kr/go/8WJtR',
  'https://flic.kr/s/0OIl',
  'https://flic.kr/p/abc',
  // Bandcamp
  'https://someband.bandcamp.com/album/an-album',
  'https://some-band.bandcamp.com/track/a-track?from=x',
  'https://abc.bandcamp.com/album/x',
  'https://-band.bandcamp.com/album/x',
  'https://someband.bandcamp.com/merch',
  // None
  'https://example.com/watch?v=abc',
  'https://shop.example/items/5',
  'not a url',
  '',
];

const TWITCH_PARENT = /&parent=[^&]*$/;

describe('MentionPost itemEmbed', () => {
  it.each(URLS.map((url) => [url]))('%s reads as parseEmbedPlayerFromUrl', (url) => {
    const ts = parseEmbedPlayerFromUrl(url);
    const bloom = itemEmbed(url);
    if (!ts) {
      expect(bloom ?? undefined).toBeUndefined();
      return;
    }
    expect(bloom).toBeDefined();
    expect({
      kind: bloom?.kind,
      source: bloom?.source,
      // Twitch's parent is the page's host on the web; the card names Mention's.
      player: bloom?.player.replace(TWITCH_PARENT, '&parent=*'),
      isGif: bloom?.isGif,
      hideDetails: bloom?.hideDetails,
    }).toEqual({
      kind: ts.type,
      source: ts.source,
      player: ts.playerUri.replace(TWITCH_PARENT, '&parent=*'),
      isGif: ts.isGif ?? false,
      hideDetails: ts.hideDetails ?? false,
    });
  });
});
