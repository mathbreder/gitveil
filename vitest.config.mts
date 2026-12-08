import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      vscode: new URL('./tests/support/vscode.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: [ 'tests/**/*.test.ts' ],
    exclude: [ 'tests/extension-host/**' ],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: [ 'src/**/*.ts' ],
      exclude: [ 'src/extension.ts' ],
      reporter: [ 'text', 'html' ],
    },
  },
});
