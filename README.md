<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
  <img alt="Daelder: bookkeeping for Dutch businesses. Self-hosted, with an MCP server." src="docs/images/banner-light.png">
</picture>

# Daelder

[![CI](https://github.com/JelmerIJff/daelder/actions/workflows/ci.yml/badge.svg)](https://github.com/JelmerIJff/daelder/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-1b2833)](LICENSE)

Self-hosted double-entry bookkeeping for Dutch businesses, with an MCP server so an AI assistant can work in the
same books. It works for the *eenmanszaak*, the *vof*, the *maatschap*, the *bv* (also as a holding), the
*stichting* and the *vereniging*.

Daelder was called Frugalbird until version 0.1.0. Already installed it? [Your installation keeps working](#installed-as-frugalbird).

[Install](#install) · [What it does](#what-it-does) · [Your data](#your-data) · [Develop](#develop)

> **Nederlands:** Daelder is een boekhoudapp voor Nederlandse bedrijven met btw-aangifte per kwartaal, nu voor de
> eenmanszaak, de vof, de maatschap, de bv (ook als holding), de stichting en de vereniging. Je draait hem zelf, op je eigen
> computer. De app en de boekhoudkundige documentatie zijn in het Nederlands; deze README en de regels voor bijdragen zijn in het Engels.
> De app zelf kun je ook in het Frans of Engels gebruiken.
> Beginnen: [docs/deploy.md](docs/deploy.md). Waarom iets zo geboekt wordt, met bron:
> [docs/beslissingen.md](docs/beslissingen.md).

> **België:** Daelder werkt ook voor een Belgische vennootschap of eenmanszaak, met btw-aangifte per kwartaal of per maand.
> Je kiest het land bij de eerste keer inloggen. Zie [Belgium](#belgium).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img alt="The dashboard: the VAT to pay this quarter, bank transactions to process, open invoices and the VAT return in short" src="docs/images/dashboard-light.png">
</picture>

## What it does

- **Sales**: contacts and products with optional numbers, invoices with gapless numbering per administration, credit notes, PDF
  with an optional SEPA QR code or your own payment link, and texts that fill in the month or quarter. In Dutch, English, German
  or French, and mailed to the customer when you say so.
- **Purchases**: upload a PDF or photo; a language model proposes supplier, date, amounts and VAT. You confirm.
- **Bank**: import CAMT.053 (also the zip your bank gives) and the CSV files of ING and bunq. Importing the same file twice adds
  nothing. One screen shows until which day you are up to date, the steps at your bank and what is missing. Matching suggestions and
  booking rules, always confirmed by you. For Belgian banks also CODA, the CSV of KBC/CBC and Belfius, the Excel
  export of Argenta and the PDF statement of a Belfius credit card.
- **Reports**: VAT return per box (*rubriek*) with drill-down, profit and loss, balance sheet, trial balance, open items.
- **Last year's annual accounts**: reads the XBRL file filed with the National Bank and prepares the opening balance.
- **Annual accounts for Belgium**: the micro and abridged models with last year's figures, a list of what is still missing, the
  XBRL file for the National Bank and a readable PDF. You file them yourself.
- **Full model of the annual accounts in Belgium**: every heading and the notes, filled in from the books where they can be and by you where they cannot. The social balance sheet, the annual report and the auditor's report are not in it.
- **Peppol for Belgium**: send a final invoice as an e-invoice and see whether it was delivered, and receive the e-invoices of suppliers as drafts, with an account of your own at Peppyrus. Not yet tried with the real service.
- **VAT numbers in VIES**: check the number of a contact, and before an invoice without VAT to another EU country; the answer is kept with its date. Not yet tried with the real service.
- **Suggested booking rules**: a counterparty that was booked the same way three times or more gets a suggestion for a rule; nothing is booked by itself.
- **Check before the VAT return**: possible double payments, foreign suppliers, reverse charge, unusual deductions and VAT without a document; each one links to its booking and can be explained.
- **Payment reminders**: overdue invoices with the amount still open, an own text for the first and later reminders; you check and send each one yourself.
- **Pay suppliers with a SEPA file**: choose open purchase invoices and upload one file at your bank. Daelder never pays by itself, and warns when a supplier's account changed or an invoice is already in a file.
- **Books as Excel in Belgium**: trial balance, ledger, journal, customers and suppliers of a year in one workbook for your accountant. There is no SAF-T file.
- **Turnover beside the VAT returns in Belgium**: the year's turnover in the books next to the returns, with the reason for every difference.
- **Interest on the director's current account in Belgium**: from the balance of every day, with the benefit in kind, the withholding tax and a draft entry. You choose the rates; published rates are shown.
- **Loan register in Belgium**: the repayment schedule of a loan, calculated or taken over from your bank. A repayment from the bank is split into capital and interest, and the entries for the end of the year are prepared as drafts.
- **Dividend of a Belgian company**: divide the result over reserves and dividend. The app shows the net asset test, keeps the statement about the liquidity test, calculates the withholding tax with the figures for return 273A, and drafts the report and the minutes for your accountant or lawyer to check.
- **Cash forecast**: the expected bank balance per week, from open and recurring invoices, VAT, loans and amounts you add. It lists every item it uses and what it does not know.
- **Budget**: a plan per account per year, spread over the months, next to what has been booked. It can start from last year.
- **Comparison with last year**: profit and loss and the balance sheet show the same period or day a year earlier, with the difference.
- **Cars in Belgium**: the deductible part of car costs by order date, fuel and CO2, per car and per year.
- **Corporate tax in Belgium**: from the result to the tax, per code of the return, with what is still provisional. You type the figures into BizTax; nothing is submitted.
- **A limit on AI costs in Belgium**: upload many purchase documents at once, see what reading them costs, and set the most it may cost. What does not fit keeps waiting.
- **Fee slips in Belgium**: fees paid per payee without VAT, who needs a slip 281.50 and what is missing. No upload file yet.
- **Payments to tax havens in Belgium**: payments and higher debts to payees in a listed country, and whether form 275F is due. You confirm the countries and add those on the Global Forum list yourself; nothing is submitted.
- **Payroll in Belgium**: the totals of the social secretariat become an entry; differences with the books and the bank need an explanation. No data per person.
- **Foreign currency in Belgium**: bank accounts and loans in another currency beside the euro books, with realised and unrealised differences and the year-end valuation. Movements are entered by hand; bank files are still in euro only.
- **Stripe and Pleo in Belgium**: a Stripe payout report split into sales, refunds and fees over a clearing account, and a Pleo export with its receipts. Anything uncertain is skipped and reported.
- **Two companies of your own in Belgium**: invoices, payments and mirrored accounts of two administrations side by side, for a member of both.
- **Second look at receipts in Belgium**: AI reads a random sample of booked documents again and the app lists what differs from the booking. It sends those files to your AI provider once more, after showing an estimated cost.
- **Tax advice in Belgium**: an AI assistant can get all figures of a company's year in one call and save its advice next to them. Every recommendation needs a legal basis, an amount and a deadline, and your accountant still has to confirm it.
- **Past sales invoices in Belgium**: invoices and credit notes from an earlier program, from e-invoices or a table with their PDFs. What the old books already hold is kept without a booking, so revenue and VAT never count twice.
- **Past financial years from Expert/M in Belgium**: upload the backup of a dossier and take over the entries, customers, suppliers and open invoices of every year that is over. See [docs/expertm.md](docs/expertm.md) (Dutch).
- **Yearly check**: one page per year with what is missing per step, such as a month without bank data or a balance on a
  suspense account, each with a link to the screen that fixes it. Also through MCP.
- **Closing**: VAT quarters and financial years are locked in the database, not only in the interface. In a *vof* or
  *maatschap* the result goes to the capital of each partner, in the proposed or your own division. For a *bv*, a draft that
  divides the result over reserves and dividend after the shareholders' decision. For a *stichting* or *vereniging* it goes to
  the free capital, and what a board member or volunteer paid in advance stays a debt until it is paid back.
- **Moving in and out**: import a Moneybird audit file (XAF 3.2 or 4.0). No audit file? Start a financial year by typing the
  opening balance and the open sales and purchase invoices. Export every table as CSV, all documents as a zip, and an audit
  file (XAF 4.0) per financial year.
- **Access for others**: invite your bookkeeper with a link, to do everything, to prepare drafts or only to look. Change or
  take back the access at any time, and see who did what.
- **MCP server**: the same use cases as the interface, over OAuth, for Claude or another MCP client. Closing periods,
  making manual entries final and moving in (audit file or opening balance) are deliberately left out.

**Bank transactions, processed with a few keys.** Pick a suggestion with a number, press Enter, on to the next one.

![Processing bank transactions: the selected row is marked and opens with two suggested purchase invoices, the first one chosen](docs/images/bank.png)

| Invoices | VAT return |
|---|---|
| ![A draft sales invoice with one line and the total](docs/images/invoice.png) | ![The VAT return of a quarter, per box](docs/images/vat.png) |

<details>
<summary><b>On a phone</b></summary>
<br>
<p>
  <img alt="The dashboard on a phone" src="docs/images/phone-dashboard.png" width="250">
  <img alt="The list of bank transactions on a phone" src="docs/images/phone-bank.png" width="250">
  <img alt="Booking one transaction on a phone" src="docs/images/phone-booking.png" width="250">
</p>
</details>

The names and amounts in the pictures are invented.

Not supported: filing the VAT return, bank connections (PSD2), the small businesses scheme (KOR), quotes, recurring
invoices and payroll. [SPEC.md](SPEC.md) has the full scope and
[docs/rechtsvormen.md](docs/rechtsvormen.md) what you do yourself for each legal form (both Dutch).

## Belgium

The first setup asks for the country of your books. The Netherlands is the default; choose Belgium for a Belgian company or
*eenmanszaak*. The choice is fixed after the first booking. A Belgian administration has:

- the choice between Dutch, French and English for the app itself, per browser (Dutch administrations have it too)
- the Belgian chart of accounts (MAR) and VAT codes for 21%, 12%, 6%, *medecontractant*, EU and import
- a VAT return per grid (*rooster*) with drill-down, per quarter or per month
- the intra-Community listing and the annual client listing
- XML files of the return and both listings, which you upload to Intervat yourself
- electronic invoices in UBL (Peppol), read without AI into the same draft as a PDF
- your own sales invoices as UBL (Peppol BIS Billing 3.0) to download, and attached when you mail an invoice; Daelder does not send them over Peppol yet
- 50% or the flat 35% VAT deduction for cars, and VAT corrections in grids 61 and 62 with a reason and a document
- a register of fixed assets with straight-line depreciation; the yearly entry and a sale are prepared as drafts
- costs and income spread over two years, as a pair of drafts on 31 December and 1 January
- invoices with the enterprise number and a structured payment reference, which the bank import recognises

Not supported for Belgium: importing or exporting an audit file, Peppol, CODA, the annual accounts for the NBB and the small businesses
exemption scheme. (The annual accounts can now be made as a file, as described above; you file them yourself.) The XML files were checked against the Intervat schema, not on Intervat itself. The choices, sources and open questions are in
[docs/beslissingen-belgie.md](docs/beslissingen-belgie.md) (BE and OE numbers, Dutch).

Daelder is not affiliated with or endorsed by the FOD Financiën.

## Status and disclaimer

Built for the author's own administration and used on one computer. It is not certified accounting software and gives no tax
advice. You remain responsible for your own books and VAT returns: compare the figures with your current software or
your accountant before you rely on them. The software comes without any warranty, see [LICENSE](LICENSE).

Daelder is not affiliated with or endorsed by Moneybird, ING or the Belastingdienst.

## Install

You need Docker with Compose, on Linux, macOS or Windows (WSL 2). There are images for amd64 and arm64.

```bash
curl -fsSL https://raw.githubusercontent.com/JelmerIJff/daelder/main/install.sh | sh
```

This makes a folder `daelder`, asks for your e-mail address and name, generates the passwords and starts the app. The
app sends no mail unless you set that up: the address only identifies your account. You can [read the script](install.sh) first; it also lists
the settings, such as another port. Running it again overwrites nothing.

Open the link that it prints and register a passkey. The app runs on http://localhost:3100 and asks for your company
details and the start date of your books the first time.

<details>
<summary><b>Install by hand</b></summary>
<br>

**1. Make a folder and get the Compose file.**

```bash
mkdir -p daelder/backups && cd daelder
curl -fsSLO https://raw.githubusercontent.com/JelmerIJff/daelder/main/deploy/docker-compose.yml
```

**2. Generate the passwords and start.** The first command never overwrites an existing `.env`.

```bash
[ -s .env ] || docker run --rm ghcr.io/jelmerijff/daelder init > .env
docker compose up -d
```

**3. Create your user** and open the link that this prints.

```bash
docker compose exec app daelder create-user --email you@example.com --name "Your Name"
```

</details>

Run these in the folder `daelder`:

| To | Run |
|---|---|
| Update | `docker compose pull && docker compose up -d` |
| Stay on one version | Set `DAELDER_VERSION=0.6.3` in `.env` |
| Make a backup now | `docker compose exec backup daelder backup` |
| Read photos and scans with AI | Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in `.env`, then `docker compose up -d` |
| Sign in with a password too, recover access and invite people by mail | Set `SMTP_URL` and `MAIL_FROM` in `.env` ([how](docs/deploy.md#mail-instellen), Dutch) |
| Mail invoices to customers | The same two settings, or `INVOICE_SMTP_URL` and `INVOICE_MAIL_FROM` for a sender of its own ([how](docs/deploy.md#facturen-mailen), Dutch) |
| Mail invoices from your own Office 365 or Gmail account | Connect it in the app, per administration ([how](docs/deploy.md#een-eigen-mailaccount-per-administratie), Dutch) |
| Connect Claude Code | `claude mcp add --transport http daelder http://localhost:3100/mcp` |

A backup is written to `backups/` at every start and once a day. Copy that folder **and `.env`** to another disk. Never run
`docker compose down -v`: `-v` deletes your books.

<a id="installed-as-frugalbird"></a>
**Installed as Frugalbird?** Keep your folder, `docker-compose.yml` and `.env` as they are. Update with
`docker compose pull && docker compose up -d`, as before; the command `frugalbird` still works too. Do not replace your
Compose file by the new one: that one belongs to a new, empty database.

**Other devices.** The app listens on `127.0.0.1` only, and passkeys work on `localhost` or over HTTPS, not on
`http://192.168.x.x`. From version 0.3.0 you can run it on your own domain: point the domain to your server, open ports 80 and 443,
and install with `curl ... | DAELDER_DOMAIN=books.example.com sh`. That adds Caddy with an automatic certificate. Do you have a reverse proxy
already? Use `DAELDER_URL=https://books.example.com` instead, and set `TRUSTED_PROXIES`. Read
[what you must do yourself](docs/deploy.md#wat-je-zelf-moet-doen) (Dutch) and [SECURITY.md](SECURITY.md) first: nobody outside this project has
audited the app. For yourself alone, a VPN is safer than a public address.

[docs/deploy.md](docs/deploy.md) (Dutch) covers restoring, reopening a period, building the image yourself and all settings.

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

[PLAN.md](PLAN.md) holds the data model and build log (Dutch). The project was built with Claude Code; `CLAUDE.md` and
`.claude/agents` hold the instructions it works with.

## Your data

- Everything is stored in your own database and a local folder (or S3-compatible storage). There is no telemetry in
  Daelder itself; `NEXT_TELEMETRY_DISABLED=1` is set in the Docker image.
- **Daelder reads e-invoices (UBL) and PDFs with text by itself.** Nothing leaves your computer for that. Without an API key it
  also reads scans and photos, with OCR on your own computer. You fill in what it did not find.
- **Receipts leave your computer when you set an API key.** With `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, each uploaded PDF or
  photo is sent to that provider for extraction. E-invoices never are. In a Belgian administration every document is first
  read on your own computer, and it is only sent when that reading is incomplete or uncertain.
- An owner can also choose the provider, model and key per administration in the app (**Instellingen**, **AI-instellingen**). That key is
  stored encrypted with `BETTER_AUTH_SECRET`, so a backup of the database does not hold it in readable form. Keep `.env` private.
- On your own computer (`http://localhost`) an owner can also connect OpenAI by signing in with ChatGPT Plus or Pro instead of a key.
  Documents then go to OpenAI through that ChatGPT account, under its terms and data settings.
- When an owner of a Belgian administration connects a Peppol provider (**Instellingen**, **Peppol**), the invoices you send go through that
  provider, and Daelder fetches the invoices of your suppliers there. The key is stored encrypted, like the key for AI.
- When an owner connects a mail account (**Instellingen**, **E-mail**), mailed invoices go through Microsoft or Google. The sign-in is stored
  encrypted with `BETTER_AUTH_SECRET`. If an owner turns on collecting purchase invoices, Daelder reads every mail in the chosen folder, every
  hour. It stores the invoices, their sender and subject; of a mail without an invoice it keeps only a hash.
- An MCP client you connect can read your books and passes what it reads to its model provider.
- Backups are not encrypted, unless you [set a key for them](docs/deploy.md#backups-versleutelen) (Dutch).

## License

[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you let others use a modified version over a
network, you must offer them its source code.
