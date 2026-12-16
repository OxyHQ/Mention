# @mention/frontend

Mention's app in Bloom's own language, laid out as an Expo app is (Bloom ADR 0012): `bloom.json` is the manifest,
`app/` the screens (file routes), and every folder of `components/`, `lib/` and `state/` a module. Bloom compiles it
to the web and to Android. The wire types are `MentionTypes`, the package `../shared-types`.

## Layout

- `bloom.json`: the app's identity (id, version, icons, permissions, platforms) and its external dependencies
  (BloomUI, the Oxy account, `MentionTypes`). Modules and their dependencies are not listed: they are the folders and
  their imports.
- `app/`: one file per address (`p/[id]/index.bloom` is `/p/:id`, `@[username]/[[tab]].bloom` is `/@:username` and
  `/@:username/:tab`). `_layout.web.bloom` is the web's root (the shell), `_layout.native.bloom` Android's (the tabs).
  Bloom writes the `Route` enum into the module `Routes` (`import Routes`; `push(Route.p(id:))`).
- `components/<Feature>/`: the views, a module per feature (`import Feed`, `import Profile`…). Tests sit beside
  the code as `*.test.bloom`.
- `lib/Core/`: servers, clients and shared helpers. Going somewhere by its address is Bloom's `push(href: "/@nate")`
  (the app's route; a URL with a scheme opens outside the app).
- `state/<Store>/`: the session and the stores.
- `locales/*.json`: the strings, read by Bloom as they are. `assets/images/`: the icons and splash `bloom.json` names.
  `public/`: files the web build serves as they are (the share image).

## Commands

From this directory, install the compiler, UI and platform runtimes from the same frozen Bun
lockfile that CI uses. Repeat the install whenever `toolchain/bun.lock` changes. The SDKs still
come from the repositories named in `bloom.json`.

```bash
bun install --cwd toolchain --frozen-lockfile --ignore-scripts
bun run bloom check                                  # type-check every module
bun run bloom test                                   # the *.test.bloom suites
bun run bloom dev web                                # the web app, rebuilt on save
bun run bloom dev web --release      # hot reload with the production API
bun run bloom build android --check-only
../../deploy/web/build.sh                    # the production web build
```

## Related documentation

- [Bloom migration plan](../../docs/bloom-migration-plan.md)
- [Bloom web port](../../docs/bloom-web-port.md)
- [Compose intent URL](docs/INTENT_URL.md)

The repository is available under [the Breathe License 1.0](../../LICENSE) — source available, not open source. See the [root README](../../README.md#license).
