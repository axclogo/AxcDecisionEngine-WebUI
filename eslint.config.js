import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  { ignores: ['dist', 'dist-app', 'node_modules'] },
  { files: ['**/*.{ts,tsx}'], extends: [...tseslint.configs.recommended, reactHooks.configs.flat.recommended], languageOptions: { globals: { ...globals.browser, ...globals.node } }, rules: { '@typescript-eslint/no-explicit-any': 'off', 'react-hooks/set-state-in-effect': 'off' } },
);
