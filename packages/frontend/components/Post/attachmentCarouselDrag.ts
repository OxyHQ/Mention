import type { ScrollViewInstance } from 'react-native';

/**
 * React Native Web supplies the current scroll node and calls the ref with
 * null when it detaches. Bind listeners to that lifetime, even if a recycled
 * post has the same number of items or gets more links while dragging.
 */
export function createCarouselDragRef() {
  let release: (() => void) | undefined;
  return (instance: ScrollViewInstance | null) => {
    release?.();
    release = undefined;
    if (!instance) return;
    const scrollView = instance as unknown as {
      getScrollableNode?: () => unknown;
      _node?: unknown;
    };
    const node = scrollView.getScrollableNode?.() ?? scrollView._node ?? instance;
    if (typeof (node as Partial<HTMLElement>).addEventListener !== 'function') return;
    release = bindDrag(node as HTMLElement);
  };
}

function bindDrag(element: HTMLElement) {
  const owner = element.ownerDocument.defaultView ?? window;
  let isDragging = false;
  let suppressPointerClick = false;
  let startXPos = 0;
  let startScrollLeft = 0;

  const handleMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    isDragging = true;
    suppressPointerClick = false;
    // Prevent text selection without cancelling the eventual click. Images
    // also need dragstart cancelled: their native drag takes over mousemove.
    event.preventDefault();
    startXPos = event.pageX;
    startScrollLeft = element.scrollLeft;
    element.style.userSelect = 'none';
    owner.addEventListener('blur', cancelDragging);
    owner.addEventListener('mouseup', stopDragging);
    owner.addEventListener('mousemove', handleMouseMove);
  };

  const stopDragging = () => {
    if (!isDragging) return;
    isDragging = false;
    owner.removeEventListener('blur', cancelDragging);
    owner.removeEventListener('mouseup', stopDragging);
    owner.removeEventListener('mousemove', handleMouseMove);
    element.style.removeProperty('user-select');
  };

  const cancelDragging = () => {
    if (!isDragging) return;
    // A release after losing focus can still dispatch a click, even when
    // the pointer never crossed the drag threshold. Cancel that tap too.
    suppressPointerClick = true;
    stopDragging();
  };

  const handleMouseMove = (event: MouseEvent) => {
    if (!isDragging) return;
    event.preventDefault();
    const x = event.pageX;
    const walk = x - startXPos;
    if (!suppressPointerClick && Math.abs(walk) <= 5) return;
    suppressPointerClick = true;
    element.scrollLeft = startScrollLeft - walk;
  };

  const preventNativeDrag = (event: DragEvent) => event.preventDefault();
  const handleClickCapture = (event: MouseEvent) => {
    if (!suppressPointerClick || event.detail === 0) return;
    // Stop React Native Web's Pressable (and the parent post) from treating
    // a dragged or cancelled press as a tap. Keyboard clicks still work.
    event.preventDefault();
    event.stopPropagation();
    suppressPointerClick = false;
  };

  element.addEventListener('mousedown', handleMouseDown);
  element.addEventListener('dragstart', preventNativeDrag);
  element.addEventListener('click', handleClickCapture, true);

  return () => {
    element.removeEventListener('mousedown', handleMouseDown);
    element.removeEventListener('dragstart', preventNativeDrag);
    element.removeEventListener('click', handleClickCapture, true);
    stopDragging();
    element.style.removeProperty('user-select');
  };
}
