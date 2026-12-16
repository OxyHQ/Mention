# Frontend (Bloom)

Mention's app in Bloom's own language, laid out by folders (`bloom.json`, `app/`, `components/`, `lib/`, `state/`; Bloom ADR 0012) for the web and Android. Root rules in `../../AGENTS.md` apply. The Expo app it replaced is on `main`, for reference only.

## Commands

Run from `packages/frontend`. Install the frozen Bloom package before the first run and whenever the toolchain changes.

```bash
bun install --cwd toolchain --frozen-lockfile --ignore-scripts
bun run bloom check                   # every module
bun run bloom test                    # the *.test.bloom files
bun run bloom dev web                 # the web app
```

## Conventions

- A screen is a file of `app/`; a module is a folder of `components/`, `lib/` or `state/`, imported by its name. Never list modules or their dependencies in `bloom.json`.
- Edit strings in `locales/*.json`: Bloom reads them as its catalogs.
- A web-only or native-only file is `X.web.bloom` / `X.native.bloom`.
- `MentionTypes` is generated in `packages/shared-types` (`generate:bloom-types` there); never edit it here.
- What depends on who is reading belongs to the account in front (Bloom's `AccountScope`, [data stores](https://github.com/OxyHQ/Bloom/blob/main/docs/bloom-data-stores.mdx)): a store of the reader's own state is `AccountScoped` (never a `static let shared` reset on a switch), screens are drawn in `PerAccount` (the layouts), and `MentionSession.client` is scoped to the account; what anyone reads the same stays one store (`sharedClient`). Why: a like made as one account was drawn liked for the next.
