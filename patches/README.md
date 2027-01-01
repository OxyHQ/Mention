# Expo Router 58.1.2

Expo 58.1.2 retains the navigation queue's mount order, the imperative bridge's
queue object, external links and the navigator's processed state. Keep the
transaction and Back integration alongside those changes. A removed navigator's
late route-name reconciliation remains a no-op.

Expo Router 58.1.2 uses its navigation theme for both the native stack host
and each scene. The old transparent scene patch affected only the first
style in the array. The theme overrode it, flashing the default light
background before the first native screen mounted. `NativeThemeBridge` now
passes Bloom's `useNavigationTheme()` to Expo Router. Bloom's `stackSceneLayout`
then paints each mounted scene with the panel's own fill.

The compiled `ExperimentalStackView` still needs the `headerShown` guard to
avoid mounting a hidden native header. Remove that hunk once upstream honors
`headerShown: false`. The pending deep-link hunks from 57.0.23 disappeared
with its navigation core. The cold deep-link browser gate lives in
`packages/e2e/tests/deep-link-boot.spec.ts`.

On a cold link, `populateParams` copied every dynamic segment into every parent
layout. The next sibling then inherited stale ids from the retained parent.
Layouts now receive their own path parameters and those of their ancestors.
The leaf still receives every path parameter. Remove this hunk when
`packages/frontend/lib/navigation/__tests__/routeParamScope.test.tsx` passes
against upstream Expo Router on Android and web.

Mount the Back subscription inside `InitialStateNavigationContainer` after
Expo resolves its initial state. On a cold Android launch the outer Suspense
fallback can commit while the container ref is still null. The previous effect
kept a permanent JavaScript listener with no ownership or state subscription,
so a swipe could only pop on release. Remove this hunk when Expo delays
registration until the ref exists and tracks subsequent ownership changes.

The same patch carries the predictive Back ownership backport, the seeded-params
forwarding and navigator-state retention (`docs/audits/2026-10-31-predictive-back`).
Forwarded from 58.0.24 to 58.0.30 unchanged except one merge: 58.0.30 wraps the
container's provider tree in its new `CanGoBackContext`/`CanDismissContext`, and
`BaseNavigationContainer.js` now nests that tree inside the backport's
`NativeBackRegistryContext`/`NavigationActionResultRegistryContext`. The two
compiled source maps upstream regenerated for 58.0.30
(`BaseNavigationContainer.js.map`, `createSeededNavigationState.js.map`) are
left as published: npm ships no TypeScript source to rebuild them from, so in
those two files the patched lines map to the nearest upstream line. The native
predictive Back gates (source-built opted and default APKs, device acceptance)
were not repeated for this forward.

# expo-video 58.0.14

The web player calls `video.play()` and drops the returned promise, so three
rejections that are not failures of the call surface as unhandled rejections:
removing, pausing or replacing media cancels a pending play (`AbortError`), a
source the browser cannot load rejects it with `NotSupportedError`, and a
browser that refuses to autoplay rejects it with `NotAllowedError`. The second
is already reported: the element's `error` event sets the player's status to
`error`, which `VideoPlayer` renders as "video unavailable", the same state as
any broken or missing media. The third leaves the element paused, so no
`playingChange` fires and `VideoPlayer` shows its poster and play button; the
viewer's tap is the gesture the browser wanted. (Mention also never autoplays
unmuted on web without one: `stores/videoMuteStore.ts`.) The patch routes every
call through `playVideo()`, which consumes exactly those three and rethrows
anything else.
Still present in 58.0.13 (all five calls); re-made against it. Remove when
upstream handles the `play()` promise.

On Android, `VideoView` lays out its `PlayerView` only after a `requestLayout`.
React Native resizes a view by setting its frame, which never measures it, so a
view moved to a new frame kept the player at its old measured size. Bloom's
media flight carries one video node from a feed card into the reel, and the
reel drew the video at the card's size, centered and small. The patch measures
and lays out the player in `onSizeChanged`. Expo links its modules as
precompiled AARs, so `packages/frontend/package.json` builds expo-video from
source (`expo.autolinking.android.buildFromSource`), or the patch would never
reach the APK. Remove both when upstream re-lays out the player on a frame change.

# react-native-screens 4.31.0

The experimental ("gamma") stack host lays its native `StackContainer` out with
the host's own bounds in its PARENT (`container.layout(l, t, r, b)`), where a
child takes coordinates in the host's space. Whenever the stack does not sit at
its parent's origin, the whole navigator is offset by the host's position a
second time. Mention's stack sits inside Bloom's AppShell panel (below the
header, inside the gutter), so on Android every screen started 110 dp lower and
8 dp further right than the panel — a blank band under the header and a double
frame. The patch lays the container out at `(0, 0, width, height)`. Measured on
a Pixel 8a release build: the container moves from (42, 578) to the panel's own
(21, 289). Still present in 4.30.1 (Expo Router 58's `ExperimentalStack` still
renders this host); remove when upstream
fixes `StackHost.onLayout` / `layoutContainerNow`.

The same stack adds every pushed screen over the last one and never removes the
screen it covers from the view tree, so the RenderThread prepared and drew every
screen of the stack each frame under the top one. On a Pixel 10 Pro release
build, scrolling a profile went from 0.9% janky frames (p50 8 ms) to 27% (p50
21 ms) after 20 pushed screens. The patch is a backport of upstream's fix,
software-mansion/react-native-screens#4633 (5.0.0-alpha.4): the push transaction
detaches the covered screen, and the top fragment is resolved from the stack
model. Popping the record (Back, predictive back, a JS pop) re-attaches it.
Remove when Mention moves to react-native-screens 5.

A new root has no previous route to slide over. Apply the native enter
transition only to pushed screens. Keep the exit and re-entry transitions for
a root covered and revealed by navigation.

A Fabric host drop also has to release its Android stack. With Explore and
Search open, reloading the development client could leave all three fragments
and their back records in the activity. Back then tried to recreate a screen
in the removed container. On host drop, remove its own contiguous back
records and its root in a single reordered batch. Keep the stack on ordinary
window detach, including while another screen covers the host. A pending
fragment commit must ignore its callback if Fabric already dropped the host.

Run `packages/frontend/scripts/perf/android-stack-reload.sh` on a connected
Android preview with Metro running and Search pushed from Explore. After it
passes, repeat the route and press Back through the keyboard, Search and
Explore. Remove the drop cleanup once the upstream stack passes this test.

# @shopify/flash-list 2.3.3

`stickyHeaderConfig.offset` does two things. It sets where a stuck header sits,
and it also puts a zero-height measuring view with `marginTop: offset` in front
of the list content, which pushes every row down by the offset. FlashList
documents the offset for a fixed bar ABOVE the list. Bloom's composition for a
native list BEHIND an overlaying `PageHeader` (docs `page-header.mdx`, "Banner
and docked tabs"; `layout.mdx`) passes `useHeaderDockInset()` as that offset, so
the tab strip docks under the header. The push then starts the list below the
header too, and a profile's banner can never reach behind the status bar and
notch.

The patch drops the `marginTop`, so the offset only places the stuck header.
FlashList's sticky math already accounts for the offset
(`findCurrentStickyIndex(…, scroll + offset)`, `top: offset`), so a header still
sticks exactly at the header's bottom edge.

Measured on a Pixel 8a release build:

- Before: the list content started at y=268 (the 121 px status bar plus the
  147 px bar), under an opaque band.
- After: the banner starts at y=0 behind the status bar, and the header is
  transparent at rest.
- The Posts, Media and Likes tabs all dock their strip under the header.

In Mention only the profile passes a non-zero offset: `useHeaderDockInset()` is
0 outside its `HeaderDockProvider`. Present since `offset` was introduced in
2.2.0, and still in 2.3.3. Remove the patch when FlashList separates the sticky
offset from a content inset.

# react-native-gesture-handler 3.5.2

The native ref probe now lives in `GestureDetector/refreshesAnimatableRef.js`.
Use the same compiled Reanimated entry there as in the gesture wrapper.

Gesture Handler reaches Reanimated through `reanimatedWrapper.js`, which loads it
with `require('react-native-reanimated')` inside a `try` (Reanimated is an
optional peer upstream). A CommonJS `require` hands the bundler the whole
module, so Metro's tree shaking (`EXPO_UNSTABLE_TREE_SHAKING`, the web export)
has to keep EVERY Reanimated export: all ~100 layout-animation presets (Zoom,
Flip, Bounce, Rotate, Lightspeed, Roll, Stretch, Pinwheel, …), the screen
transitions and the rest, none of which Mention or Bloom uses, in the startup
`__common` chunk of every page load.

The patch imports by name the members Gesture Handler reads (the v3 API
reads more of them than 2.32 did: `isSharedValue`, `NativeEventsManager`,
`setGestureState`, `useComposedEventHandler`, `useEvent`, `useHandler`,
`useSharedValue` and the default export's `createAnimatedComponent`).
Worklets keeps its upstream optional `require`. Mention always installs Reanimated, so the
optional-peer fallback has nothing to fall back from. Only `lib/module` is
patched: it is what the web export resolves, and native bundles are not tree
shaken. Measured on one `expo export --platform web` of the same commit:
`__common` −230,769 bytes raw (4,590,570 → 4,359,801), −25.8 KB gzip;
`react-native-reanimated` in `__common` 722 → 500 KiB (layout animations
241 → 101 KiB; what stays is Reanimated's own web layout-animation runtime,
which every animated component imports, and the Fade and Slide presets Bloom
and the app use). Still `require()` in 3.4.0, which reads the same members.
3.4.0 also probes Reanimated's `AnimatedComponent` with
`require('react-native-reanimated/src/…')`. Metro resolves the package itself
to `lib/module` on web, so that `src` path brought a second copy of
Reanimated's source tree into `__common` (+501 KB raw, +88 KB gzip of initial
JavaScript). The patch points the probe at
`lib/module/createAnimatedComponent/AnimatedComponent`, the same build the
import above loads; the probe's answer is unchanged (Reanimated 4.7.1 has no
`_refreshComponentRef` in either build). Remove the patch when upstream
imports Reanimated statically.

# react-native-css 3.1.0-rc.1

Backport of [nativewind/react-native-css#511](https://github.com/nativewind/react-native-css/pull/511).
Metro serializes compiled stylesheets as JSON: an omitted `color-mix` percentage
inside an array becomes `null`. The native runtime previously left that slot
unconsumed, rejected the remaining arguments, and discarded valid colors such as
Tailwind `text-white/50`. On a Pixel 8a camera this painted inactive mode labels
black. Consume the omitted percentage placeholder and retain the CSS complementary
weight calculation. The source and both published JS builds carry the same fix;
installed CJS/ESM regression tests use the real compiler's serialized descriptors.
Remove the patch when the installed upstream release includes #511.
