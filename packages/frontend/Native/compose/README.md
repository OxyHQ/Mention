# Mention on Android without React Native (Compose)

Bloom ADR 0004, N-P2. Mention as a Compose app: the root is Bloom's host, and the screens are
`.bloom` compiled to Kotlin (`Sources/MentionNative`, built on the islands' views). The
application ID is the real one:

- `org.mention.app` for a store build;
- `org.mention.app.dev` for the development copy.

The code's package is `org.mention.app`.

This folder is the native project's own layer. It sits beside `Native/android/`, React Native's
layer, and the two never mix.

`bloom-native emit --target kotlin-compose . --module MentionNative --std JSON,Core,HTTP
--android-project <dir> --app-id org.mention.app.dev` writes the Gradle project, and this folder is
laid over it. It holds:

- the activity (the theme, deep links, and an appearance preview);
- the bench's network;
- Mention's glyphs.

A bench build (with `fixture/` in the APK's assets) answers the screens' reads from the feed
bench's fixture. That is Mention #2268's 150 posts, drawn by the islands' own mappers. It refuses
every other request, and logs the same `BLOOM_BENCH` lines as React Native's bench
(`feed-page <n>`, `net-blocked <host>`). Any other build reads Mention's API.
