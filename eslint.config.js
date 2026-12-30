import js from '@eslint/js';
import globals from 'globals';

export default [
  { files: ['interface/**', 'src/panel/**'], languageOptions: { globals: { ...globals.browser, ...globals.worker } } },
  { files: ['test/interfaces/{seeds,walk}.js'], languageOptions: { globals: globals.browser } },
  { ignores: ['data/', 'node_modules/', 'engine/', 'bench/others/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: {
      'max-len': [
        'error',
        {
          code: 120,
          ignoreUrls: true,
          ignoreStrings: true,
          ignoreTemplateLiterals: true,
          ignoreRegExpLiterals: true,
          ignoreComments: false,
        },
      ],
      'max-statements-per-line': ['error', { max: 1 }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Naming a field only to leave it out of the rest is how fields are removed here.
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
      complexity: ['warn', 20],
    },
  },
];
