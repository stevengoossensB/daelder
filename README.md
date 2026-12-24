# Dossio

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-1b2833)](LICENSE)

Self-hosted double-entry bookkeeping for Belgian companies (*vennootschap*) and sole traders (*eenmanszaak*), with an MCP
server so an AI assistant can work in the same books.

Dossio is the Belgian version of [Daelder](https://github.com/JelmerIJff/daelder) by Jelmer IJff, changed since
24 December 2026: Belgian VAT, chart of accounts, listings, invoices and identifiers. Both are free software under the
AGPL-3.0. The author of Daelder is not involved in this version.

[Install](#install) · [What it does](#what-it-does) · [Your data](#your-data) · [Develop](#develop)

> **Nederlands:** Dossio is een boekhoudapp voor Belgische ondernemingen, met btw-aangifte per kwartaal of per maand. Je
> draait hem zelf. Beginnen: [docs/deploy.md](docs/deploy.md). Waarom iets zo geboekt wordt, met bron en open vragen:
> [docs/beslissingen.md](docs/beslissingen.md).

![The dashboard: the VAT to pay this period, bank transactions to process, open invoices and the VAT return in short](docs/images/dashboard.png)

## What it does

- **Sales**: contacts, products, invoices with gapless numbering per administration, credit notes, PDF.
- **Purchases**: upload a PDF or photo; a language model proposes supplier, date, amounts and VAT. You confirm.
- **Bank**: import CAMT.053 and ING CSV files. Importing the same file twice adds nothing. Matching suggestions and
  booking rules, always confirmed by you.
- **Reports**: VAT return per grid (*rooster*) with drill-down, intra-Community listing, annual customer listing, profit
  and loss, balance sheet, trial balance, open items.
- **Intervat**: XML files for the VAT return and both listings. You upload them yourself.
- **Closing**: VAT periods (quarter or month) and financial years are locked in the database, not only in the interface.
- **Moving out**: export every table as CSV and all documents as a zip.
- **MCP server**: the same use cases as the interface, over OAuth, for Claude or another MCP client. Closing periods and
  making invoices and manual entries final are deliberately left out.

| Invoices | VAT return |
|---|---|
| ![A final sales invoice with its journal entry](docs/images/invoice.png) | ![The VAT return of a quarter, per grid](docs/images/vat.png) |

The names and amounts in the pictures are invented.

Not supported yet: Peppol/UBL (mandatory between Belgian businesses since 1 January 2026), receiving invoices by e-mail,
CODA, filing through Intervat by itself, annual accounts for the NBB, the exemption scheme for small businesses, a
financial year other than the calendar year, quotes, recurring invoices and payroll. [SPEC.md](SPEC.md) has the full
scope and [PLAN.md](PLAN.md) the next steps (Dutch).

## Status and disclaimer

It is not certified accounting software and gives no tax advice. You remain responsible for your own books and VAT
returns: compare the figures with your current software or your accountant before you rely on them. The files for Intervat
have been checked against the published schemas, not on Intervat itself. The software comes without any warranty, see
[LICENSE](LICENSE).

Dossio is not affiliated with or endorsed by the FOD Financiën, ING or any other organisation named here.

## Install

You need Git, Docker with Compose, and Node 24 with pnpm 10. As long as this repository is private and has no release,
build the image yourself:

```bash
git clone https://github.com/stevengoossensB/dossio.git && cd dossio
scripts/init-prod-env.sh
pnpm prod up -d --build
pnpm prod exec app dossio create-user --email you@example.com --name "Your Name"
```

Open the link that this prints and register a passkey. The app runs on http://localhost:3100 and asks for your legal form,
company details and VAT period the first time. It never sends mail: the address only identifies your account.

A backup is written to `backups/` at every start and once a day. Copy that folder **and `.env.prod`** to another disk.
Never run `pnpm prod down -v`: `-v` deletes your books.

After a release (a tag such as `v0.2.0`) of a public repository, `install.sh` installs the published image without the
source code. The app listens on `127.0.0.1` only, and passkeys work on `localhost` or over HTTPS.
[docs/deploy.md](docs/deploy.md) (Dutch) covers that, other devices, restoring, reopening a period and all settings.

## Develop

You need Node 24 or newer, pnpm 10 and Docker.

```bash
cp .env.example .env
pnpm install
docker compose up -d
pnpm db:bootstrap && pnpm db:migrate && pnpm db:seed
pnpm create-user --email you@example.test --name "Dev"
pnpm dev
```

Open the link from `create-user` once the server runs on http://localhost:3000. Tests, conventions and how to send a
change are in [CONTRIBUTING.md](CONTRIBUTING.md).

## How it is built

Next.js, TypeScript, PostgreSQL 18 with Drizzle, Better Auth and the MCP TypeScript SDK.

| Path | Contents |
|---|---|
| `src/core` | Bookkeeping logic and parsers: pure functions, no framework or database |
| `src/services` | Use cases, shared by the interface and the MCP tools |
| `src/mcp` | MCP server and tools |
| `src/db` | Schema, migrations, row-level security |
| `src/app`, `src/components` | Interface |

Three rules carry the design: money is integer cents, every booking is a balanced journal entry that reports are derived
from, and the database itself refuses changes to final documents, closed periods and other administrations.

[docs/historie/daelder-plan.md](docs/historie/daelder-plan.md) holds the data model and build log of Daelder (Dutch).
The project was built with Claude Code; `CLAUDE.md` and
`.claude/agents` hold the instructions it works with.

## Your data

- Everything is stored in your own database and a local folder (or S3-compatible storage). There is no telemetry in
  Dossio itself; `NEXT_TELEMETRY_DISABLED=1` is set in the Docker image.
- **Receipts leave your computer when you set an API key.** With `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, each uploaded
  purchase document is sent to that provider for extraction. Without a key you fill in the fields yourself.
- An MCP client you connect can read your books and passes what it reads to its model provider.
- Backups are not encrypted.

## License

[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you let others use a modified version over a
network, you must offer them its source code.
