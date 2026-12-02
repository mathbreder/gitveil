import { eslintConfigs, getEslintImportConfig } from '@mathbreder/eslint-config';

export default eslintConfigs.defineConfig([
  {
    ignores: [ 'out/**', 'coverage/**', 'node_modules/**', '*.vsix', 'l10n/**' ],
  },
  ...eslintConfigs.baseConfig,
  ...eslintConfigs.typeCheckedConfig,
  ...getEslintImportConfig({
    project: [ './tsconfig.json' ],
    noUnresolvedIgnore: [ '^vscode$' ],
  }),
]);
