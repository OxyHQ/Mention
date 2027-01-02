import type { ComponentType, PropsWithChildren } from 'react';
import { Slot } from './router';

export { usePathname as useSectionPathname } from './router';

/** Web and Deck keep the same layout mounted above the routed tabs. */
export function SectionSlot({ frame: Frame }: { frame?: ComponentType<PropsWithChildren> }) {
  const screen = <Slot />;
  return Frame ? <Frame>{screen}</Frame> : screen;
}
