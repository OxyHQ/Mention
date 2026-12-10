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

| Node                    | Where                                                                                                                      | Count |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----: |
| `Skeleton`              | `MentionCards` `FeedCard`, `ProfileCard`, `StarterPackCard` (the profile's Feeds, Lists, Starter packs and Followers tabs) |    12 |
| `StatBar`               | `MentionPost/PostPollLive` (a post's live poll)                                                                            |     1 |
| `CappedChipRow`, `Chip` | `MentionProfile/ProfileLinks` (the bio's links)                                                                            |     2 |
| `EmptyState`            | `MentionProfile/ProfileScreen`                                                                                             |     1 |

Closing those five nodes in the Kotlin backend turns two routes of `MentionNative` from a web
fallback into pure screens (3 of 21 real native routes today, 5 after).

## The same list for Search and Explore (open PR #2309)

`bloom-native emit … --module MentionSearch` on #2309's head (`Sources/MentionSearch`, `MentionTrends`,
`MentionCards`) stops with 30 constructs not covered, all nodes:

| Node            | Count | Where                                                                                                                        |
| --------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------- |
| `Skeleton`      |    18 | `TrendItemRow` 6, `StarterPackCard` 4, `ProfileCard` 4, `FeedCard` 4, `ExploreTrendsStrip` 1 (that one with `SkeletonGroup`) |
| `EmptyState`    |     8 | `SearchScreen` 4, `ExploreWhoToFollow` 2, `ExploreTrending` 1, `ExploreStarterPacks` 1                                       |
| `Sparkline`     |     2 | `TrendItemRow`                                                                                                               |
| `SkeletonGroup` |     1 | `ExploreTrendsStrip`                                                                                                         |

Together with the profile list above, **seven nodes** (`Skeleton`, `SkeletonGroup`, `EmptyState`,
`Sparkline`, `StatBar`, `Chip`, `CappedChipRow`) are all that keeps the profile, its connections,
Search and Explore from being native routes of `MentionNative` (3 of 21 real native routes today, up
to 7 with them). Notifications, compose, saved and the profile tab also wait for a native Oxy session
client; settings has no pure screen.
