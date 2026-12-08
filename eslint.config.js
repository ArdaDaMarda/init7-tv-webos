import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['build/', 'dist/', 'node_modules/', 'tools/probe/'] },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
    },
  },
  {
    files: ['src/app/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.browser, PalmServiceBridge: 'readonly' },
    },
  },
  {
    // webOS JS service: CommonJS on the TV's Node 8+ runtime (no optional chaining, nullish coalescing, etc.)
    files: ['src/service/**/*.js'],
    languageOptions: { ecmaVersion: 2017, sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['scripts/**', 'test/**', 'tools/**/*.mjs', '*.js'],
    languageOptions: { globals: globals.node },
  },
  {
    // evaluated inside the app over DevTools (tools/avsync/README.md)
    files: ['tools/avsync/run.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
  },
];
