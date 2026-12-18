import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import noNonJsdocComments from './eslint-rules/no-non-jsdoc-comments.mjs';
import { formattingConfig } from './eslint-rules/formatting-config.mjs';

/** Rules written for this repository, registered under the `local/` prefix. */
const localPlugin = {
  rules: {
    'no-non-jsdoc-comments': noNonJsdocComments,
  },
};

/** Build output, generated files and tool scratch directories. */
const ignored = {
  ignores: ['dist/', 'coverage/', 'reports/', '.stryker-tmp/', 'src/generated-version.ts'],
};

/** The SDK source, its tests and the local lint rules. */
const lintedFiles = ['src/**/*.ts', 'tests/**/*.ts', 'eslint-rules/**/*.mjs'];

/**
 * Type-aware rules for the SDK source, its tests and the local lint rules.
 * `noInlineConfig` means there is no per-line escape hatch: every exception has to be made here.
 */
const typescriptSources = {
  files: lintedFiles,
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      project: './tsconfig.eslint.json',
      tsconfigRootDir: import.meta.dirname,
    },
  },
  linterOptions: {
    noInlineConfig: true,
  },
  plugins: {
    '@typescript-eslint': tseslint.plugin,
    local: localPlugin,
  },
  rules: {
    'local/no-non-jsdoc-comments': 'error',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
  },
};

/**
 * Tests cast `HttpClient.request` mocks to `ReturnType<typeof vi.fn>`, which erases the mocked
 * signature, so every `mockImplementation(async ...)` looks like a promise passed where a void
 * return is expected. Tests skip only that argument check; `src/` keeps the rule in full.
 */
const testOverrides = {
  files: ['tests/**/*.ts'],
  rules: {
    '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false } }],
  },
};

/** Blank lines and indentation, so spacing never needs a review comment. */
const formatting = {
  files: lintedFiles,
  ...formattingConfig,
};

export default defineConfig(ignored, typescriptSources, testOverrides, formatting);
