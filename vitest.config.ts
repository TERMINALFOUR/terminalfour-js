import { defineConfig } from 'vitest/config';

/**
 * Minimum coverage for `src/`. `npm run test:coverage` fails when any metric drops below its
 * threshold. Raise these by hand when coverage goes up, so they only ever move upward.
 */
const coverageThresholds = {
  statements: 99,
  branches: 94,
  functions: 100,
  lines: 99,
};

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ['tests/fast-check.setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated-version.ts'],
      reporter: ['text-summary', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      reportOnFailure: true,
      thresholds: coverageThresholds,
    },
  },
});
