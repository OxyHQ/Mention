/** @jest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyWatchPlaybackVideo, preloadWatchPlayback } from '../WatchPlaybackBoundary.web';

const mockEvaluation = jest.fn();
const mockMount = jest.fn();
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({
    debug: (_message: string, { error }: { error: unknown }) => {
      throw error;
    },
  }),
}));
jest.mock('../WatchPlaybackVideo', () => {
  mockEvaluation();
  return {
    WatchPlaybackVideo: ({ video }: { video: { source: string } }) => {
      mockMount(video.source);
      return <span>Active video</span>;
    },
  };
});

it('preloads only code, then reuses it for permitted playback', async () => {
  expect(mockEvaluation).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([preloadWatchPlayback(), preloadWatchPlayback()]);
  });
  expect(mockEvaluation).toHaveBeenCalledTimes(1);
  expect(mockMount).not.toHaveBeenCalled();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LazyWatchPlaybackVideo video={{ source: 'movie.mp4' }} />));
    expect(container.textContent).toBe('Active video');
    expect(mockMount).toHaveBeenCalledWith('movie.mp4');
    expect(mockEvaluation).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
