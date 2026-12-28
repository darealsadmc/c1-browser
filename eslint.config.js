import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['data/', 'node_modules/', 'engine/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: {
      'max-len': ['error', { code: 120, ignoreUrls: true, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreRegExpLiterals: true, ignoreComments: false }],
      'max-statements-per-line': ['error', { max: 1 }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      complexity: ['warn', 20],
    },
  },
];
