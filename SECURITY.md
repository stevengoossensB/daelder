# Security

## Reporting a vulnerability

Please do not open a public issue. Use **Report a vulnerability** on the **Security** tab of this repository on GitHub.
Describe the problem, how to reproduce it and what it gives access to. Do not include real bookkeeping data.

This is a spare-time project: there is no guaranteed response time and no bounty. Only the latest version of `main` gets
fixes.

## Of particular interest

- Reading or changing data of another administration, through the interface, a service or an MCP tool
- Bypassing row-level security, or changing final documents and closed periods as the application role
- Problems in signing in, registration links, OAuth or MCP tokens
- Files that harm the import parsers, the document upload or the PDF rendering

## What to know when you run it

- The supplied setups listen on `127.0.0.1` only. A reverse proxy with HTTPS in front works, but the app has not been
  hardened or audited for the open internet: keep it inside your own network or VPN. Doing otherwise is your own
  responsibility.
- The passwords in `docker-compose.yml` and `.env.example` are public and for development only.
  `dossio init` and `scripts/init-prod-env.sh` generate random ones for real use.
- Backups and stored documents are not encrypted by Dossio. Protect the disk they are on.
