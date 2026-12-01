# Mention's native host (Android, no React Native)

Bloom ADR 0004, N-P2: Mention as a Compose app whose root is Bloom's host and whose screens are
`.bloom` compiled to Kotlin (`Sources/MentionNative`, on the islands' views). Its own application
ID, `org.mention.app.native`: the store app (`org.mention.app`) is untouched.

`bloom-native emit --target kotlin-compose . --module MentionNative --std JSON,Core,HTTP
--android-project <dir> --app-id org.mention.app.native` writes the Gradle project; this folder's
`android/` is laid over it (the activity, the bench's network, the app's name).

A bench build (`fixture/` in the APK's assets) answers the screens' reads from the feed bench's
fixture (Mention #2268's 150 posts, drawn by the islands' own mappers) and refuses every other
request, logging the same `BLOOM_BENCH` lines as React Native's bench (`feed-page <n>`,
`net-blocked <host>`). A build without `fixture/` reads nothing yet: the API source is next.
