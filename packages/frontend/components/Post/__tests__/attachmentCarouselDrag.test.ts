import type { ScrollViewInstance } from 'react-native';
import { createCarouselDragRef } from '../attachmentCarouselDrag';

function carousel() {
  const owner = new EventTarget();
  const style = {
    userSelect: '',
    removeProperty() {
      this.userSelect = '';
    },
  };
  const node = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: owner },
    style,
    scrollLeft: 100,
  });
  const instance = { getScrollableNode: () => node } as unknown as ScrollViewInstance;
  return { owner, node, instance };
}

function send(target: EventTarget, type: string, pageX: number, detail = 1) {
  const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, pageX, detail });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it('allows taps and keyboard clicks but suppresses the click following a drag', () => {
  const ref = createCarouselDragRef();
  const { node, owner, instance } = carousel();
  ref(instance);
  send(node, 'mousedown', 50);
  send(owner, 'mousemove', 46);
  send(owner, 'mouseup', 46);
  expect(node.scrollLeft).toBe(100);
  expect(send(node, 'click', 46)).toBe(false);
  send(node, 'mousedown', 50);
  send(owner, 'mousemove', 30);
  expect(node.scrollLeft).toBe(120);
  send(owner, 'mouseup', 30);
  expect(send(node, 'click', 30, 0)).toBe(false);
  expect(send(node, 'click', 30)).toBe(true);
  expect(send(node, 'click', 30)).toBe(false);
  ref(null);
});

it('releases active listeners when a row is recycled or unmounted', () => {
  const ref = createCarouselDragRef();
  const first = carousel();
  const second = carousel();
  ref(first.instance);
  send(first.node, 'mousedown', 50);
  expect(first.node.style.userSelect).toBe('none');
  ref(second.instance);
  expect(first.node.style.userSelect).toBe('');
  send(first.owner, 'mousemove', 30);
  expect(first.node.scrollLeft).toBe(100);
  expect(send(first.node, 'mousedown', 50)).toBe(false);
  send(second.node, 'mousedown', 50);
  send(second.owner, 'blur', 50);
  expect(send(second.node, 'click', 50)).toBe(true);
  ref(null);
  expect(send(second.node, 'mousedown', 50)).toBe(false);
});
