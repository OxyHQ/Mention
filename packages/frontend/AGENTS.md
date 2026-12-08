# Frontend (Bloom)

Mention's app in Bloom's own language (`Package.bloom`, `Sources/`) for the web and Android. Root rules in `../../AGENTS.md` apply. The Expo app it replaced is on `main`, for reference only.

## Commands

Run from `packages/frontend` with the `bloom` command.

```bash
bloom check                   # every module
bloom test                    # Tests/
bloom dev                     # the web app
bun run bloom-catalogs        # Resources/Localizable from locales/
```

## Conventions

- Edit strings in `locales/*.json`, then run `bun run bloom-catalogs`; never hand-edit `Resources/Localizable/`. Gate: `validate:bloom-catalogs`.
- `MentionTypes` is generated from `packages/shared-types` (`generate:bloom-types` there); never edit it here.
