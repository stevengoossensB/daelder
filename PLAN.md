# Dossio: plan

Dossio is de Belgische versie van Daelder. De opbouw van de code (tenant-isolatie, datamodel, constraints, bankimport)
is niet veranderd en staat in [docs/historie/daelder-plan.md](docs/historie/daelder-plan.md). Verwijzingen in de code naar
een paragraaf of fase van PLAN.md gaan daarover; alleen de MCP-tabel (paragraaf 8) staat hieronder. Fiscale keuzes met bron
staan in [docs/beslissingen.md](docs/beslissingen.md): BE1 en verder voor België, B1 en verder voor de keuzes uit Daelder.

## Voortgang

- [x] Belgische basis (24-12-2026): btw-codes en roosters, aangifte per kwartaal en maand, intracommunautaire opgave,
  klantenlisting, bestanden voor Intervat, MAR-rekeningschema, vennootschap en eenmanszaak, ondernemingsnummer,
  factuurvermeldingen, gestructureerde mededeling. De XAF-import, de afronding op hele euro's en de Nederlandse codes zijn
  verwijderd. Migratie 0014 werkt alleen op een lege database (BE17).

## Volgende stappen

Nog niet gebouwd, in de volgorde die het meeste oplevert:

1. **Peppol**: facturen versturen en ontvangen als UBL (Peppol BIS 3.0) via een dienst met een access point.
2. **Import** van klanten, leveranciers en beginbalans uit Expert/M.
3. **Facturen per e-mail** ontvangen in dezelfde controlelijst als de uploads.
4. **CODA** naast CAMT.053. De ING-csv die nu werkt, is het Nederlandse formaat.
5. **Jaarrekening** voor de NBB, met resultaatverwerking (OE6) en gebroken boekjaar (OE7).

## 8. MCP

- Endpoint `/mcp`, alleen POST, JSON-antwoord, een verse server per request.
- `requireMcpAuth` controleert handtekening, issuer, audience (`{APP_URL}/mcp`) en
  verlooptijd. Geen token geeft 401 met `WWW-Authenticate` en `resource_metadata`;
  een write-tool met alleen `read` geeft 403 `insufficient_scope`.
- **Administratie uit het token.** Tussen inloggen en toestemming kies je de
  administratie (overgeslagen bij een lidmaatschap). `consentReferenceId` bewaart
  die keuze op consent en refresh token; `customAccessTokenClaims` zet haar als
  claim in het token en weigert uitgifte als het lidmaatschap weg is. Geen enkele
  tool heeft een parameter voor de administratie. Een connector is dus een
  administratie.
- Access tokens zijn JWT's en niet intrekbaar: levensduur 10 minuten, en
  `withAdministration` controleert het lidmaatschap bij elke aanroep opnieuw.
- Clients registreren via CIMD. Dynamic client registration blijft uit tenzij de
  proef met Claude in fase 2 laat zien dat het nodig is.
- Conventies: namen in snake_case, Zod-schema voor in- en uitvoer, bedragen als
  integer centen, lijsten met `limit` (maximaal 100) en `cursor`, annotaties
  `readOnlyHint`, `destructiveHint`, `idempotentHint`. Elke write-tool vereist
  `idempotency_key`.
- Bestanden: `get_document` en `request_export` geven een ondertekende download-URL
  die vijf minuten geldig is. Uploaden kan inline (base64 tot 5 MB) of via
  `request_document_upload`, dat een eenmalige upload-URL teruggeeft.

| Fase | Lezen (scope `read`) | Schrijven (scope `write`) |
|---|---|---|
| 2 | `get_administration`, `list_ledger_accounts`, `list_vat_codes` | |
| 3 | `list_contacts`, `get_contact`, `list_products`, `list_sales_invoices`, `get_sales_invoice`, `get_document` | `create_contact`, `update_contact`, `create_product`, `update_product`, `create_sales_invoice_draft`, `update_sales_invoice_draft`, `create_credit_note_draft` |
| 4 | `list_purchase_documents`, `get_purchase_document` | `request_document_upload`, `upload_purchase_document`, `update_purchase_document_draft`, `book_purchase_document`, `register_private_payment`, `reverse_purchase_document` |
| 5 | `list_bank_accounts`, `list_bank_transactions`, `get_bank_transaction` (met match-suggesties), `list_booking_rules` | `import_bank_file`, `book_bank_transaction`, `reverse_bank_booking`, `create_booking_rule`, `update_booking_rule`, `confirm_booking_proposals` |
| 6 | `get_vat_report`, `get_profit_and_loss`, `get_balance_sheet`, `list_open_items`, `get_ledger_account_statement`, `list_journal_entries`, `get_dashboard`, `get_period_status`, `get_trial_balance`, `list_manual_entries`, `get_manual_entry`, `get_vat_period`, `get_intra_listing`, `get_client_listing` | `create_manual_entry_draft`, `update_manual_entry_draft`, `request_export` |
| 7 | | |

Niet via MCP: factuur definitief maken, memoriaal definitief maken, periode of jaar
afsluiten, alles wat verwijdert, instellingen, grootboekschema en
btw-codes wijzigen.
