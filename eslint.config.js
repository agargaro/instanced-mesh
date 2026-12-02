import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';

const formatting = stylistic.configs.customize({
  jsx: false,
  semi: true,
  commaDangle: 'never',
  arrowParens: true,
  braceStyle: '1tbs',
  blockSpacing: true,
  indent: 2,
  quoteProps: 'as-needed',
  quotes: 'single'
});

const runtimeSyntax = [
  { selector: 'BinaryExpression[operator="in"]', message: 'Read an is* flag instead of the in operator.' },
  { selector: 'BinaryExpression[operator="instanceof"]', message: 'Read an is* flag instead of instanceof.' },
  { selector: 'ForOfStatement', message: 'Use an indexed for loop with a precomputed length.' },
  { selector: 'ForInStatement', message: 'Use an indexed for loop with a precomputed length.' },
  { selector: 'ForStatement > BinaryExpression.test > MemberExpression.right[property.name="length"]', message: 'Precompute the length: for (let i = 0, l = array.length; i < l; i++).' },
  { selector: 'CallExpression[callee.property.name=/^(forEach|map|filter|reduce|reduceRight|some|every|find|findIndex|findLast|findLastIndex|flatMap)$/]', message: 'Use an indexed for loop instead of a callback array method.' },
  { selector: 'UnaryExpression[operator="delete"]', message: 'delete changes the object shape; assign undefined or null instead.' },
  { selector: 'AssignmentExpression[left.object.property.name="prototype"] > FunctionExpression.right:not([params.0.name="this"])', message: 'Declare the receiver explicitly (this: InstancedMesh2): the prototype of a generic class is typed with any type arguments.' },
  { selector: 'AssignmentExpression[left.object.property.name="prototype"] > ArrowFunctionExpression.right', message: 'Prototype methods must be function expressions with an explicit this parameter.' }
];

const typeLocationSyntax = [
  { selector: 'ExportNamedDeclaration[exportKind="type"][source]', message: 'Export public types only from src/index.ts.' }
];

export default defineConfig([
  { ignores: ['build/**', 'dist-site/**', 'coverage/**', 'benchmarks/results/**', '.cache/**', '.claude/worktrees/**', 'test-results/**', 'playwright-report/**'] },
  { files: ['**/*.js'], extends: [js.configs.recommended, formatting] },
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, formatting],
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.json',
          './tsconfig.node.json',
          './tests/browser/tsconfig.json',
          './tsconfig.types.json'
        ],
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/explicit-function-return-type': ['error', {
        allowExpressions: true,
        allowTypedFunctionExpressions: true,
        allowHigherOrderFunctions: true
      }],
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-inferrable-types': 'error',
      '@typescript-eslint/no-unnecessary-condition': ['error', { allowConstantLoopConditions: true }],
      '@typescript-eslint/strict-boolean-expressions': 'error',
      '@typescript-eslint/promise-function-async': 'error',
      '@typescript-eslint/explicit-member-accessibility': ['error', { accessibility: 'explicit' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-shadow': 'error',
      '@typescript-eslint/no-use-before-define': ['error', { functions: false, classes: true, variables: true, typedefs: true }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }]
    }
  },
  {
    files: ['tests/**/*.ts', 'benchmarks/**/*.ts', 'examples/**/*.ts', 'new-examples/**/*.ts', 'scripts/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off'
    }
  },
  {
    files: ['tests/**/*.ts', 'benchmarks/**/*.ts'],
    rules: { '@typescript-eslint/unbound-method': 'off' }
  },
  {
    files: ['tests/types/**/*.ts'],
    rules: { '@typescript-eslint/no-unused-expressions': 'off' }
  },
  {
    files: ['src/**/*.ts'],
    // Hot-path exceptions disable limits that only eslint.style.config.js runs; that config, which runs every rule, reports unused directives.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'no-restricted-syntax': ['error', ...runtimeSyntax],
      'prefer-rest-params': 'error'
    }
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/index.ts'],
    rules: { 'no-restricted-syntax': ['error', ...runtimeSyntax, ...typeLocationSyntax] }
  },
  {
    files: ['src/**/features/**/*.ts'],
    rules: { '@typescript-eslint/no-unsafe-declaration-merging': 'off' }
  }
]);
