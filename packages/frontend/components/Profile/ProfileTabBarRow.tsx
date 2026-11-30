import type React from 'react';
import { useSurfaceFill } from '@oxy.so/bloom/styles';
import { Embed, VStack, toElement } from '@oxy.so/bloom-language';

/** Opaque surface for the profile's scrollable Bloom tab bar. */
export function ProfileTabBarRow({ children }: { children: React.ReactNode }) {
  const surfaceFill = useSurfaceFill();
  return toElement(VStack(Embed(children)).background('surfaceFill').border('border', 'thin', 'bottom'));
}
