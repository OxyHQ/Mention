import { createContext } from 'react';
import type { EmptyStateVariant } from '@oxy.so/bloom/empty-state';

/**
 * Where the empty states below it sit, which is what Bloom's two sizes mean:
 * `comfortable` has a screen to itself, `compact` is a section inside a page that
 * already has its own chrome (a profile's tab, under the whole profile header).
 */
export const EmptyStatePlacement = createContext<EmptyStateVariant>('comfortable');
