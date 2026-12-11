# Frontend (Bloom)

Mention's app in Bloom's own language, laid out by folders (`bloom.json`, `app/`, `components/`, `lib/`, `state/`; Bloom ADR 0012) for the web and Android. Root rules in `../../AGENTS.md` apply. The Expo app it replaced is on `main`, for reference only.

## Commands

Run from `packages/frontend` with the `bloom` command.

```bash
bloom check                   # every module
bloom test                    # the *.test.bloom files
bloom dev web                 # the web app
```

## Conventions

- A screen is a file of `app/`; a module is a folder of `components/`, `lib/` or `state/`, imported by its name. Never list modules or their dependencies in `bloom.json`.
- Edit strings in `locales/*.json`: Bloom reads them as its catalogs.
- A web-only or native-only file is `X.web.bloom` / `X.native.bloom`.
- `MentionTypes` is generated in `packages/shared-types` (`generate:bloom-types` there); never edit it here.
