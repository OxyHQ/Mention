import TestRenderer, { act } from 'react-test-renderer';

import PostAttachmentsRow from '../PostAttachmentsRow';

/**
 * A sensitive post's link covers are pictures too. There is no cover to put on a
 * link card, so it carries no picture and never becomes an inline player.
 */
const links: { image?: unknown }[] = [];
const embeds: unknown[] = [];

jest.mock('../Attachments', () => ({
  PostAttachmentMedia: () => null,
  PostAttachmentArticle: () => null,
  PostAttachmentLink: (props: { image?: unknown }) => {
    links.push(props);
    return null;
  },
  PostAttachmentExternalEmbed: (props: unknown) => {
    embeds.push(props);
    return null;
  },
  PostAttachmentPoll: () => null,
  PostAttachmentNested: () => null,
  PostAttachmentEvent: () => null,
  PostAttachmentRoom: () => null,
}));
jest.mock('@/components/Podcast/PostPodcastAttachment', () => ({
  PostPodcastAttachment: () => null,
}));
jest.mock('@/components/Post/JobCard', () => ({ __esModule: true, default: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenVisible: () => true }));
jest.mock('@/lib/oxyServices', () => ({ oxyServices: { assets: { renderUrl: String } } }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@oxy.so/bloom/zoomable-media-gallery', () => ({ ZoomableMediaGallery: () => null }));
jest.mock('@oxy.so/bloom/media-flight', () => ({
  useMediaFlight: () => ({ registerAnchor: jest.fn(), measureAnchor: jest.fn(), flyTo: jest.fn() }),
}));
jest.mock('@/stores/videoPlayerRegistry', () => ({
  holdAcrossTransition: jest.fn(),
  peekVideoPlayer: () => undefined,
  videoPlayerKey: (postId: string, mediaId: string) => `${postId}:${mediaId}`,
}));
jest.mock('@/stores/externalEmbedsStore', () => ({
  useExternalEmbedsStore: (selector: (s: { prefs: Record<string, unknown> }) => unknown) =>
    selector({ prefs: {} }),
}));

const documents = [
  {
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: 'A video',
    imageUrl: 'https://cdn/cover.jpg',
  },
];

function render(sensitive: boolean) {
  links.length = 0;
  embeds.length = 0;
  const props: Record<string, unknown> = { documents, sensitive };
  act(() => {
    TestRenderer.create(<PostAttachmentsRow postId="post-1" {...props} />);
  });
}

it('plays an embeddable link inline on an ordinary post', () => {
  render(false);
  expect(embeds).toHaveLength(1);
});

it('shows a sensitive post’s link as a card with no picture and no player', () => {
  render(true);
  expect(embeds).toHaveLength(0);
  expect(links).toHaveLength(1);
  expect(links[0].image).toBeUndefined();
});
