import {
  createStandardRouterNavigator,
  extendRouterActions,
  type NavigatorContentProps,
  RouterActionHandling,
  StackRouter,
} from 'expo-router';
import { type ComponentType, createContext, type PropsWithChildren, use } from 'react';

// Expo probes each child with NAVIGATE before choosing the owner of a URL.
// Leave sibling visits to (app), whose native stack can show the previous
// screen during Back. Each visit still has its own seeded child route.
const sectionRouter = extendRouterActions(StackRouter, (_, action) =>
  action.type === 'NAVIGATE' || action.type === 'PUSH'
    ? RouterActionHandling.Unhandled
    : RouterActionHandling.Delegate,
);

// Both scenes can be visible while the edge gesture is in progress. Their
// tabs and queries must follow the local route, not the foreground URL.
const SectionPath = createContext('');
export function useSectionPathname() {
  return use(SectionPath);
}

type Props = { frame?: ComponentType<PropsWithChildren> };
function SectionContent({
  state,
  descriptors,
  frame: Frame,
}: NavigatorContentProps<object, Record<string, never>, Props>) {
  const page = state.routes[state.index];
  if (!page) return null;
  const screen = descriptors[page.key]?.render();
  return (
    <SectionPath value={page.href?.split(/[?#]/, 1)[0] ?? ''}>
      {Frame ? <Frame>{screen}</Frame> : screen}
    </SectionPath>
  );
}

export const SectionSlot = createStandardRouterNavigator(SectionContent, sectionRouter, {
  activityDefaultThreshold: 1,
  nativeBackNavigation: (state) => state.index === 0,
});
