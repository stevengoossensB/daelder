# syntax=docker/dockerfile:1.7
# Daelder as one image: the Next.js standalone server, Chromium for the pdfs, the Postgres 18
# client for backups, and the bundled scripts (migrations, create-user, backup, restore).

FROM node:24-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml .pnpmfile.cjs ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN SKIP_BUILD_TYPECHECK=1 pnpm build && pnpm build:ops
# Next's file tracing copies only part of playwright and playwright-core (they load files by path at
# runtime): put the complete packages into the standalone tree, at the same pnpm paths.
RUN set -eu; pw=$(readlink -f node_modules/playwright); core=$(readlink -f "$(dirname "$pw")/playwright-core"); \
    for dir in "$pw" "$core"; do \
      target=".next/standalone/${dir#/app/}"; rm -rf "$target"; mkdir -p "$(dirname "$target")"; cp -R "$dir" "$target"; \
    done

# The installed version of Playwright, for the Chromium that belongs to it. In a file of its own, so that Chromium is
# only downloaded again when this version changes.
FROM deps AS playwright-version
RUN node -p "require('playwright/package.json').version" > /playwright-version

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    INTERNAL_APP_URL=http://127.0.0.1:3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    STORAGE_DRIVER=local \
    STORAGE_DIR=/data/storage \
    EXPERTM_DIR=/data/expertm \
    BACKUP_DIR=/backups
# Postgres 18 client from the PGDG repository (Debian ships an older one), then Chromium for the
# pdf rendering, with its system libraries. Another version of Playwright looks for another Chromium.
# Tesseract and Poppler read scanned invoices without AI (BE47).
COPY --from=playwright-version /playwright-version /tmp/playwright-version
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-nld tesseract-ocr-fra tesseract-ocr-deu \
 && npx -y "playwright@$(cat /tmp/playwright-version)" install --with-deps --only-shell chromium \
 && apt-get purge -y gnupg && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* /root/.npm
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/dist/ops ./ops
COPY --from=build /app/src/db/migrations ./ops/migrations
COPY --from=build /app/src/db/migrations-belgium ./ops/migrations-belgium
COPY docker/expertm ./ops/expertm
COPY docker/init-env.sh ./ops/init-env.sh
COPY docker/daelder.sh /usr/local/bin/daelder
# The command's name before the app was renamed: installations from then still use it.
RUN ln -s daelder /usr/local/bin/frugalbird
RUN mkdir -p /data/storage /backups && chown node:node /data/storage /backups
# Shared with the Expert/M converter, which runs as another user (docs/expertm.md).
RUN mkdir -p /data/expertm && chown node:node /data/expertm && chmod 777 /data/expertm
USER node
EXPOSE 3000
# An update first makes a backup of the database and every document. That may take minutes, and an app that
# is called unhealthy meanwhile makes `docker compose up -d` give up on the backup service.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15m --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["daelder"]
CMD ["serve"]
