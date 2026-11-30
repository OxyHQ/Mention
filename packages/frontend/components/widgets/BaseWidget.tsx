import type { ReactNode } from 'react';
import { Divider } from '@oxy.so/bloom/divider';
import { Text } from '@oxy.so/bloom/typography';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import { Embed, HStack, VStack, toElement } from '@oxy.so/bloom-language';
import { Card as LCard } from '@oxy.so/bloom-language/containers';

const useTextStyles = createTokenStyles(() => ({
  title: { fontSize: 15, lineHeight: 24, fontWeight: '700' },
}));

type BaseWidgetProps = {
  title?: string;
  icon?: ReactNode;
  divider?: boolean;
  children: ReactNode;
};

export function BaseWidget({ title, icon, divider, children }: BaseWidgetProps) {
  const textStyles = useTextStyles();
  return toElement(LCard(Embed(title && (
    toElement(HStack(Embed(<Text style={textStyles.title}>{title}</Text>), Embed(icon && toElement(VStack(Embed(icon))))).justify('between').align('center'))
  )), VStack(Embed(children)), /* The rule under a widget in a stacked rail: 8px of the card's
                  gap plus this margin keep the 16px it always sat below. */ Embed(divider ? <Divider style={{ marginTop: 8 }} /> : null)).style('plain').radius('none').spacing('sm').margin('bottom', 'lg'));
}
