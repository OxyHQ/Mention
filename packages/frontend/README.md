# @mention/frontend

Mention's app in Bloom's own language: `Package.bloom` is the manifest and `Sources/` holds its
modules, compiled by Bloom to the web (`MentionWeb`) and to Android (`MentionNative`, laid over
`Native/compose/`). The wire types are `MentionTypes`, written from `@mention/shared-types`.

## Layout

- `Package.bloom`: the app's identity (id, version, icons, permissions) and its modules.
- `Sources/<Module>/`: the app's `.bloom` modules. `Tests/<Module>Tests/`: their `bloom test` suites.
- `Native/compose/`: the Android host's own layer over the generated Compose project.
- `locales/*.json`: the strings people edit. `bun run bloom-catalogs` writes them into
  `Resources/Localizable/`, the catalogs bloomc checks `String(localized:)` keys against;
  `bun run bloom-catalogs:check` fails when those are stale.
- `assets/images/`: the icons and splash `Package.bloom` names. `public/`: files the web build
  serves as they are (the share image the backend's page cards point at).

## Commands

From this directory, with the `bloom` command:

```bash
bloom check                                  # type-check every module
bloom test                                   # the Tests/ suites
bloom dev                                    # the web app, rebuilt on save
../../deploy/web/build.sh                    # the production web build
```

## Related documentation

- [Bloom migration plan](../../docs/bloom-migration-plan.md)
- [Bloom web port](../../docs/bloom-web-port.md)
- [Compose intent URL](docs/INTENT_URL.md)

The repository is available under [the Breathe License 1.0](../../LICENSE) — source available, not open source. See the [root README](../../README.md#license).
