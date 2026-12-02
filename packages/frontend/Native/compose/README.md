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
laid over it. It holds the activity: the theme and an appearance preview.

The app reads Mention's API. Deep links, the bench's fixture network and Mention's own glyphs come
back with the Bloom runtime that carries them (App Links, Bloom #1343; the HTTP interceptor and app
glyphs, Bloom #1287).
