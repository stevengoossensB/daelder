# Contributing

Issues and pull requests are welcome, in English or Dutch. For anything larger than a fix, open an issue first so we can
agree on the approach.

## Never share real financial data

Do not put real bank files, audit files, receipts, invoices or screenshots of your own books in an issue, a pull request
or a test. Replace names, account numbers, amounts and dates. If a parser fails on your file, share the structure with
invented values.

`fixtures/` is for your own real files and is ignored by git; you do not need it to run the tests. `tests/fixtures/`
holds files with the structure of real exports and invented contents (see B59 and B69 in
[docs/beslissingen.md](docs/beslissingen.md)). `pnpm anonymize:fixtures` and `pnpm anonymize:xaf` make those from
`fixtures/`; they are tailored to the maintainer's files.

## Setup

Follow "Develop" in the [README](README.md), then:

| Command | What it does |
|---|---|
| `pnpm typecheck` | TypeScript |
| `pnpm lint` | ESLint, including the rule that keeps `src/core` pure |
| `pnpm test` | Unit and integration tests; uses its own database on the development Postgres |
| `pnpm test --project core` | Only `src/core`, no database needed |
| `pnpm test:e2e` | Playwright on port 3200; run `pnpm exec playwright install chromium` once |

The backup test needs `pg_dump` 18 and otherwise runs it from the `postgres:18` Docker image.

## Rules

[CLAUDE.md](CLAUDE.md) has the full list (Dutch). It applies to people and coding agents alike. The main points:

- **Money is integer cents.** No floats anywhere.
- **Every booking is a balanced journal entry**, and reports read only journal entries.
- **Final invoices and closed periods never change.** Corrections are new entries.
- **Every table in `public` has `administration_id`, a row-level security policy and an isolation test.** Add its
  privileges to `src/db/app-privileges.ts`.
- **Bookkeeping logic lives in `src/core`** as pure functions, with the test written first.
- **Every use case is a service** in `src/services` with both an interface and an MCP tool, unless SPEC.md excludes it.
  Register tools in `src/mcp/tool-manifest.ts`.
- **Do not guess Dutch tax rules.** Look them up at belastingdienst.nl or wetten.overheid.nl and record the choice with
  its source in `docs/beslissingen.md`.
- **Belgian rules sit next to the Dutch ones**, in the `belgium` folders, and never change them. Look them up at
  financien.belgium.be and record them with a BE number in `docs/beslissingen-belgie.md`.
- Migrations that have been merged are not edited; add a new one.
- Interface text is Dutch, code and commit messages are English.

## Pull requests

Keep them to one subject, add tests, and make sure typecheck, lint and tests pass. Say how you checked the change, and for
bookkeeping changes which rule and source it follows. You may use AI tools; you are responsible for what you submit.

By contributing you agree that your contribution is licensed under [AGPL-3.0-only](LICENSE).

Found a security problem? Do not open an issue, see [SECURITY.md](SECURITY.md).
