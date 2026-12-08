import { eslintConfigs, getEslintImportConfig } from '@mathbreder/eslint-config';

export default eslintConfigs.defineConfig([
  {
    ignores: [ 'out/**', 'out-tests/**', 'coverage/**', 'node_modules/**', '*.vsix', 'l10n/**', '.vscode-test/**' ],
  },
  ...eslintConfigs.baseConfig,
  ...eslintConfigs.typeCheckedConfig,
  ...getEslintImportConfig({
    project: [ './tsconfig.json' ],
    noUnresolvedIgnore: [ '^vscode$' ],
  }),
]);
