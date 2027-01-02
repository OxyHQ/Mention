/** @jest-environment jsdom */

import { act, createElement } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MenuPressBoundary } from '../MenuPressBoundary';

jest.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: 'div',
}));

it('keeps a portalled menu item from pressing the row the menu hangs from', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onRow = jest.fn();
  const onItem = jest.fn();
  const root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      createElement(
        'div',
        { onClick: onRow },
        <MenuPressBoundary>
          {createPortal(
            <button type="button" onClick={onItem}>
              Delete
            </button>,
            document.body,
          )}
        </MenuPressBoundary>,
      ),
    ),
  );
  // React listens for a portal's events on the portal's own container.
  await act(async () => document.querySelector('button')?.click());
  expect(onItem).toHaveBeenCalledTimes(1);
  expect(onRow).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
