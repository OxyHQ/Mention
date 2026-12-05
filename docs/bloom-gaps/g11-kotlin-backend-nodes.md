# G11: the Kotlin backend does not draw the nodes the pure profile screens use

Goal: `MentionNative` (Android without React Native) draws the profile and its connections, as pure
Bloom, instead of `ComingScreen` (the `profile` and `connections` routes).

`g11-native-profile-and-connections.patch` is that wiring, written and checked with `bloomc`
(0 errors): `MentionNative` depends on `MentionPost`, `MentionProfile` and `MentionTypes`, a
`ProfileRoute` draws `ProfileScreen` with MentionPost's `PostItem` as its rows (a post and a person
pushed as the app's routes, a channel and unknown places on mention.org), and a `ConnectionsRoute`
draws `ConnectionsScreen`. It is not applied, because the native host stops building:

```bash
cd packages/frontend
git apply ../../docs/bloom-gaps/g11-native-profile-and-connections.patch
bloom-native emit --target kotlin-compose . --module MentionNative --std JSON,Core,HTTP \
  --android-project /tmp/kt --app-id org.mention.app.dev
```

`bloom-native` built from Bloom `main` (ce354145c) emits the 28 files of the host without the patch
and, with it, stops with `16 construct(s) not covered`:

| Node | Where | Count |
|---|---|---:|
| `Skeleton` | `MentionCards` `FeedCard`, `ProfileCard`, `StarterPackCard` (the profile's Feeds, Lists, Starter packs and Followers tabs) | 12 |
| `StatBar` | `MentionPost/PostPollLive` (a post's live poll) | 1 |
| `CappedChipRow`, `Chip` | `MentionProfile/ProfileLinks` (the bio's links) | 2 |
| `EmptyState` | `MentionProfile/ProfileScreen` | 1 |

Closing those five nodes in the Kotlin backend turns two routes of `MentionNative` from a web
fallback into pure screens (3 of 21 real native routes today, 5 after).
