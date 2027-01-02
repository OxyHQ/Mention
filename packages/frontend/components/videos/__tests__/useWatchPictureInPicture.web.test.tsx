/** @jest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useWatchPictureInPicture } from '../useWatchPictureInPicture.web';

function fixture() {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const video = document.createElement('video');
  element.appendChild(video);
  const host = document.createElement('div');
  const root = createRoot(host);
  const state = { current: { getContainer: () => element } };
  const changed = jest.fn();
  let owner: Element | null = null;
  let toggle: ReturnType<typeof useWatchPictureInPicture>;
  const setOwner = (next: Element | null) => {
    owner = next;
    video.dispatchEvent(
      new Event(next === video ? 'enterpictureinpicture' : 'leavepictureinpicture'),
    );
  };
  const open = jest.fn(async () => setOwner(video));
  const close = jest.fn(async () => setOwner(null));
  Object.defineProperties(document, {
    pictureInPictureEnabled: { configurable: true, value: true },
    pictureInPictureElement: { configurable: true, get: () => owner },
    exitPictureInPicture: { configurable: true, value: close },
  });
  Object.defineProperties(video, {
    requestPictureInPicture: { configurable: true, value: open },
    readyState: { configurable: true, value: 4 },
    videoWidth: { configurable: true, value: 1280 },
  });
  function Harness({ allowed }: { allowed: boolean }) {
    toggle = useWatchPictureInPicture(state, allowed ? changed : undefined);
    return null;
  }
  const mount = (allowed = true) => act(() => root.render(<Harness allowed={allowed} />));
  const dispose = () => {
    act(() => root.unmount());
    element.remove();
    for (const key of [
      'pictureInPictureEnabled',
      'pictureInPictureElement',
      'exitPictureInPicture',
    ]) {
      Reflect.deleteProperty(document, key);
    }
  };
  return { video, open, close, changed, mount, setOwner, toggle: () => toggle, dispose };
}

let f: ReturnType<typeof fixture>;
beforeEach(() => {
  f = fixture();
});
afterEach(() => f.dispose());

it('waits for permission and real video metadata, and drops the action on an empty source', () => {
  f.mount(false);
  expect(f.toggle()).toBeUndefined();
  Object.defineProperty(f.video, 'videoWidth', { value: 0 });
  f.mount();
  expect(f.toggle()).toBeUndefined();
  Object.defineProperty(f.video, 'videoWidth', { value: 640 });
  act(() => f.video.dispatchEvent(new Event('loadedmetadata')));
  expect(f.toggle()).toEqual(expect.any(Function));
  Object.defineProperty(f.video, 'readyState', { value: 0 });
  act(() => f.video.dispatchEvent(new Event('emptied')));
  expect(f.toggle()).toBeUndefined();
});

it.each(['disabled', 'unavailable', 'unsupported', 'failed'])(
  'offers no action when %s',
  (reason) => {
    if (reason === 'disabled') f.video.disablePictureInPicture = true;
    if (reason === 'unavailable')
      Object.defineProperty(document, 'pictureInPictureEnabled', { value: false });
    if (reason === 'unsupported') Reflect.deleteProperty(f.video, 'requestPictureInPicture');
    if (reason === 'failed') Object.defineProperty(f.video, 'error', { value: {} });
    f.mount();
    expect(f.toggle()).toBeUndefined();
    expect(f.open).not.toHaveBeenCalled();
  },
);

it('responds to browser entry and exit, keeps focus and only releases the owned video', async () => {
  f.mount();
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  act(() => f.setOwner(f.video));
  expect(f.changed).toHaveBeenLastCalledWith(true);
  await act(async () => f.toggle()?.(false));
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.changed).toHaveBeenLastCalledWith(false);
  await act(async () => f.toggle()?.(true));
  expect(f.changed).toHaveBeenLastCalledWith(true);
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
  act(() => f.setOwner(document.createElement('video')));
  await act(async () => f.toggle()?.(false));
  f.mount(false);
  expect(f.close).toHaveBeenCalledTimes(1);
});

it('coalesces pending requests and closes a late grant after access is revoked', async () => {
  let grant!: () => void;
  f.open.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        grant = () => {
          f.setOwner(f.video);
          resolve();
        };
      }),
  );
  f.mount();
  const click = f.toggle();
  act(() => {
    click?.(true);
    click?.(true);
  });
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(f.changed).not.toHaveBeenCalledWith(true);
  f.mount(false);
  await act(async () => grant());
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.changed).not.toHaveBeenCalledWith(true);
  click?.(true);
  expect(f.open).toHaveBeenCalledTimes(1);
});

it('preserves inline playback on rejection and removes controls after a policy denial', async () => {
  f.mount();
  f.open.mockRejectedValueOnce(new DOMException('activation expired', 'NotAllowedError'));
  await act(async () => f.toggle()?.(true));
  expect(f.changed).not.toHaveBeenCalledWith(true);
  f.open.mockRejectedValueOnce(new DOMException('policy', 'SecurityError'));
  await act(async () => f.toggle()?.(true));
  expect(f.open).toHaveBeenCalledTimes(2);
  expect(f.toggle()).toBeUndefined();
  expect(f.close).not.toHaveBeenCalled();
});

it('releases on permission change, even if the video remains mounted', async () => {
  f.mount();
  await act(async () => f.toggle()?.(true));
  f.mount(false);
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.changed).toHaveBeenLastCalledWith(false);
  expect(f.toggle()).toBeUndefined();
});
