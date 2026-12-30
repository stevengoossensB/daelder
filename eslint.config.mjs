import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import nextVitals from 'eslint-config-next/core-web-vitals';

const coreBans = [
  { group: ['next', 'next/*'], message: 'src/core is framework-free.' },
  { group: ['drizzle-orm', 'drizzle-orm/*', 'pg', 'pg/*'], message: 'src/core has no database access.' },
  { group: ['node:*'], message: 'src/core has no Node built-ins.' },
  { group: ['@/*', '!@/core', '!@/core/*'], message: 'src/core may only import from src/core.' },
];
const outsideCore = { group: ['../../*'], message: 'src/core may only import from src/core.' };

export default tseslint.config(
  { ignores: ['.claude/**', 'node_modules/**', '.next/**', '.next-e2e/**', '.next-e2e-mail/**', 'fixtures/**', 'coverage/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts', 'drizzle/**', 'dist/**', 'src/db/migrations/**', 'src/db/migrations-belgium/**'] },
  ...nextVitals,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { module: 'writable', require: 'readonly', __dirname: 'readonly' } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // src/core is pure: no framework, database, node built-ins or code outside src/core.
    files: ['src/core/**/*.ts'],
    ignores: ['src/core/**/*.test.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [...coreBans, outsideCore] }] },
  },
  {
    // Tests of src/core may also read the hand-calculated fixtures in tests/fixtures.
    files: ['src/core/**/*.test.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: coreBans }] },
  },
);
