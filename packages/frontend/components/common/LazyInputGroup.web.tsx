import {
  Children,
  type ComponentProps,
  createElement,
  isValidElement,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from 'react';
import { View } from 'react-native';
import { type InputGroupModule, loadedInputGroup, preloadInputGroup } from './inputGroupLoader.web';

// Bloom's input group is drawn by the composer's poll options, the new channel
// or community form and the job application, which load in different async
// chunks, so a static import from each made Metro share it between them and
// hoist it into `__common`, which every page load downloads. They all go
// through one `import()` instead (inputGroupLoader.web.ts), and the loaders of
// the chunks that draw it start it together with their own (LazyComposeScreen,
// sharedRouteScreens, the apply route), so it is in before they render.

type InputGroupProps = ComponentProps<InputGroupModule['InputGroup']>;
type InputGroupAddonProps = ComponentProps<InputGroupModule['InputGroupAddon']>;

/**
 * Bloom's `InputGroupAddon`. Bloom's group finds its addons by element type
 * (`child.type === InputGroupAddon`) to place them before or after the input,
 * so `InputGroup` below swaps each of these for Bloom's own addon; drawn
 * outside a group, it is Bloom's addon once loaded.
 */
export function InputGroupAddon(props: InputGroupAddonProps) {
  const Addon = loadedInputGroup()?.InputGroupAddon;
  return Addon ? <Addon {...props} /> : null;
}

function withBloomAddons(children: ReactNode, Addon: InputGroupModule['InputGroupAddon']) {
  return Children.map(children, (child) =>
    isValidElement(child) && child.type === InputGroupAddon
      ? createElement(Addon, child.props as InputGroupAddonProps)
      : child,
  );
}

function drawInputGroup(module: InputGroupModule, { children, ...props }: InputGroupProps) {
  return (
    <module.InputGroup {...props}>
      {withBloomAddons(children, module.InputGroupAddon)}
    </module.InputGroup>
  );
}

const LoadingInputGroup = lazy(() =>
  preloadInputGroup().then((module) => ({
    default: (props: InputGroupProps) => drawInputGroup(module, props),
  })),
);

/** The group's shell height per Bloom size (Bloom's text field geometry), held while it loads. */
const INPUT_GROUP_HEIGHT: Record<NonNullable<InputGroupProps['size']>, number> = {
  xs: 24,
  sm: 32,
  md: 36,
  lg: 44,
};

/** Bloom's `InputGroup`, loaded with the first chunk that draws one. */
export function InputGroup(props: InputGroupProps) {
  // Chosen once, so a group never swaps component type (and its input's state) mid-edit.
  const [module] = useState(loadedInputGroup);
  if (module) return drawInputGroup(module, props);
  const minHeight = INPUT_GROUP_HEIGHT[props.size ?? 'md'];
  return (
    <Suspense fallback={<View style={{ minHeight }} />}>
      <LoadingInputGroup {...props} />
    </Suspense>
  );
}
