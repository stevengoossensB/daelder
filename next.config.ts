import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The Docker image runs the self-contained server from .next/standalone.
  output: 'standalone',
  // The image is built without tests/ (see .dockerignore); `pnpm typecheck` checks the whole project.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === '1' },
  // The e2e server gets its own build folder, so it can run next to a normal dev server (one per folder).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Development only: bottom left is where the account menu is.
  devIndicators: { position: 'bottom-right' },
  // Receipts and photos go through a server action (max 20 MB, see MAX_UPLOAD_BYTES).
  // Updates come from Dependabot and the weekly audit, so `next dev` adds no upgrade block to AGENTS.md.
  experimental: { serverActions: { bodySizeLimit: '21mb' }, agentUpgrade: false },
  // src/lib/pdf-text.ts loads it in a thread of its own, which the tracing of the standalone server does not see.
  outputFileTracingIncludes: { '/**': ['./node_modules/unpdf/**/*'] },
  // The screens are written in Dutch; this puts their texts in the language of the visitor (src/i18n/transform.cjs, BE86).
  turbopack: { rules: { '*.tsx': { condition: { all: [{ not: 'foreign' }, { path: /^src[\\/](app|components)[\\/]/ }] }, loaders: ['./src/i18n/loader.cjs'] } } },
  serverExternalPackages: ['pg', 'playwright', 'playwright-core', 'sharp', 'heic-convert', 'imapflow'],
};

export default nextConfig;
