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

- The supplied setups listen on `127.0.0.1` only. From version 0.3.0 the app is made to run behind HTTPS on the internet,
  with the supplied Caddy or your own reverse proxy. Do not put version 0.2.0 or older on the internet.
- What you must do yourself (updates, firewall, encrypted disk, a backup elsewhere) is in
  [docs/deploy.md](docs/deploy.md#wat-je-zelf-moet-doen).
- The passwords in `docker-compose.yml` and `.env.example` are public and for development only.
  `daelder init` and `scripts/init-prod-env.sh` generate random ones for real use.
- The database and stored documents are not encrypted by Daelder. Protect the disk they are on. Backups are encrypted only when you set
  `BACKUP_ENCRYPT_TO`. That keeps them from being read, not from being replaced: anybody with the public key can make a backup that opens.

## What was reviewed

There has been **no external audit**. Before version 0.3.0 (December 2026) AI subagents (Claude) that had not written the
code reviewed it in several rounds: one on signing in, tokens, the proxy setting and the installation, one on uploads,
parsers, PDF files and the separation of administrations. They read the code and attacked a running installation with
invented data. They found nothing of high severity. What they rated medium was fixed and checked again by the same
reviewers: import files, long texts and many requests at the same time that kept the server busy for everybody or used up its
memory, unlimited lookups of unknown MCP clients, connecting an app from an old session, and a consent screen that did not
show which app was asking.

Giving others access (roles, invitations, revoking) was reviewed the same way after 0.4.0, in eight rounds by a subagent that had
not written it. Again nothing of high severity. What it rated medium was fixed and checked again: an export that held a working
upload link of somebody else, an old session that worked again after a new invitation, somebody with an administration of
their own on a shared installation who could claim another person's address before that person was invited, and an old browser
tab that changed another administration than it showed.

Signing in with a password, recovery and invitations by mail (PLAN.md, phase 18) were reviewed the same way. Nobody got in with only a
password. Two findings were rated medium and fixed: an app that a thief had connected could survive a recovery, and a stranger who kept
guessing could keep out somebody without a passkey.

A user had version 0.6.2 reviewed by two AI reviewers. Nothing was rated high or critical. All seven findings are fixed in 0.6.3.

Known and still open, all rated low:

- Any passkey counts, also one that does not ask for a PIN, fingerprint or face. Requiring that would lock out existing users.
- Without `TRUSTED_PROXIES` one visitor can use up the limits of everybody behind the proxy and so block signing in.
- About fifty addresses together can hold up MCP connections for as long as they keep sending requests.
- An earlier registration link stays valid until it is used or expires, also after a newer one is made, and removing a passkey
  does not end the sessions it started. Revoke those under **Mijn toegang**.
- Without mail, nobody checks that an address in an invitation belongs to whoever opens the link. Send the link to that person only.
- Many addresses together can still use up the attempts for the password of one account. A passkey, a remembered device and a recovery keep working.
- With mail set up, whoever can read a mailbox can get into that account, also when it only has a passkey: recovery works for everybody.
- An owner who invites an address can see from the link whether it has an account on that installation.
- Restoring a backup also restores access that was revoked after it was made. Check **Mensen met toegang** after a restore.
- A change that is already being saved when access is revoked is still completed.
- There is no limit on storage. Exports are kept, and a zip is built in memory.
- A large, malicious import can keep the other users of the same administration waiting for minutes. Other administrations go on.
- Two users who work together, or several users who import large files at once, can make the others wait. One user cannot.
- Four large uploads by one user to a page that does not expect them wait for each other until the browser gives up.
- Bank transactions with very long texts, imported before there was a limit, make the list slow.
- Import files are read in the server itself, not in a separate process with a time limit.
- Chromium, which makes the PDF files, runs without its own sandbox. It has no network and no secrets. A logo is used as uploaded.
- A receipt can have any number of pages. Set a spending limit at your AI provider.
- Backup files can be read by other users of the same computer, unless you close the folder or encrypt them.
- Unknown clients at the sign-out address of OAuth each write an error to the log.

Not tested: a memory limit on the container, a real domain and certificate, HTTP/2 and HTTP/3, physical security keys, IPv6 on a Linux server and S3 storage.
