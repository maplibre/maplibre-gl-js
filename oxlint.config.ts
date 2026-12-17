import {defineConfig} from 'oxlint';
import vitest from '@vitest/eslint-plugin';

export default defineConfig({
    plugins: ['typescript', 'vitest'],
    jsPlugins: [
        '@stylistic/eslint-plugin',
        'eslint-plugin-tsdoc',
        {name: 'eslint-js', specifier: 'oxlint-plugin-eslint'},
        {name: 'import-js', specifier: 'eslint-plugin-import-x'},
        {name: 'vitest-js', specifier: '@vitest/eslint-plugin'},
        './build/oxlint-rules/prefer-type-for-data-shapes.js',
    ],
    categories: {correctness: 'off'},
    options: {
        typeAware: true,
        reportUnusedDisableDirectives: 'error',
    },
    ignorePatterns: ['.claude/**', 'build/rolldown/**', 'staging/**', 'coverage/**', 'node_modules/**', 'docs/**', 'dist/**', 'site/**', 'test/integration/bundler/*/**'],
    overrides: [{
        files: ['**/*.ts', '**/*.js'],
        excludeFiles: ['test/bench/**'],
        rules: {
            'import-js/order': ['error', {
                groups: [
                    ['builtin', 'external', 'internal', 'unknown', 'parent', 'sibling', 'index', 'object'],
                    'type'
                ],
                'newlines-between': 'always'
            }],
            'typescript/no-import-type-side-effects': 'error',
            'typescript/consistent-type-imports': ['error', {fixStyle: 'inline-type-imports'}],
            'typescript/prefer-optional-chain': 'error',
            'typescript/prefer-reduce-type-parameter': 'error',
            'typescript/prefer-return-this-type': 'error',
            'typescript/prefer-for-of': 'error',
            'typescript/no-unnecessary-type-assertion': 'error',
            'typescript/prefer-includes': 'error',
            'typescript/prefer-string-starts-ends-with': 'error',
            'typescript/array-type': ['error', {default: 'array-simple'}],
            'local/prefer-type-for-data-shapes': 'error',

            'no-dupe-class-members': 'error',
            'no-unused-vars': ['warn', {argsIgnorePattern: '^_'}],
            'logical-assignment-operators': ['error', 'always', {enforceForIfStatements: true}],
            'prefer-object-spread': 'error',
            'prefer-object-has-own': 'error',
            'object-shorthand': 'error',
            'no-useless-computed-key': 'error',
            'no-object-constructor': 'error',
            'no-useless-constructor': 'error',
            'no-restricted-properties': ['error', {object: 'Object', property: 'assign'}],
            'no-warning-comments': 'error',
            'prefer-const': ['error', {destructuring: 'all'}],
            'prefer-template': 'error',
            'no-redeclare': 'error',
            'eslint-js/no-restricted-syntax': [
                'error',
                {
                    'selector': 'CallExpression[callee.property.name=\'forEach\']',
                    'message': 'Do not use forEach. Use for...of for iteration, map for mapping, or reduce for accumulation instead.'
                },
                {
                    'selector': 'CallExpression[callee.name="expect"][arguments.0.type="BinaryExpression"][arguments.0.operator="instanceof"]',
                    'message': 'Do not use instanceof inside expect(). Use toBeInstanceOf() instead.'
                },
                {
                    'selector': 'CallExpression[callee.name="expect"][arguments.0.type="CallExpression"][arguments.0.callee.property.name="contains"][arguments.0.callee.object.property.name="classList"], CallExpression[callee.name="expect"][arguments.0.type="UnaryExpression"][arguments.0.operator="!"][arguments.0.argument.type="CallExpression"][arguments.0.argument.callee.property.name="contains"][arguments.0.argument.callee.object.property.name="classList"]',
                    'message': 'Do not use classList.contains inside expect(). Use toContain() on classList directly instead.'
                }
            ],

            '@stylistic/member-delimiter-style': 'error',
            '@stylistic/quotes': ['error', 'single'],
            '@stylistic/indent': 'error',
            '@stylistic/semi': 'error',
            'eslint-js/array-bracket-spacing': 'error',
            'eslint-js/key-spacing': 'error',
            'eslint-js/object-curly-spacing': ['error', 'never'],
            'eslint-js/template-curly-spacing': 'error',
            'eslint-js/no-multiple-empty-lines': ['error', {max: 1}],
            'tsdoc/syntax': 'warn'
        }
    }, {
        files: ['src/**/*.test.ts', 'test/**/*.test.{ts,js}'],
        rules: {
            ...vitest.configs.recommended.rules,

            'vitest/expect-expect': ['error', {
                assertFunctionNames: ['expect', 'expect.*', 'expect*', 'equalWithPrecision'],
            }],
            // Vitest also accepts Chai assertions such as expect(value).to.not.contain(item).
            'vitest/valid-expect': 'off',
            'vitest-js/valid-expect': ['error', {maxArgs: 2}],
            'vitest/valid-title': ['error', {allowArguments: true}],

            'vitest/no-duplicate-hooks': 'error',
            'vitest/require-to-throw-message': 'error',
            'vitest/no-test-return-statement': 'error',
            'vitest/prefer-hooks-in-order': 'error',
            'vitest/prefer-hooks-on-top': 'error',
            'vitest/require-awaited-expect-poll': 'error',

            'vitest/consistent-test-it': ['error', {fn: 'test', withinDescribe: 'test'}],
            'vitest/consistent-vitest-vi': ['error', {fn: 'vi'}],
            'vitest/prefer-importing-vitest-globals': 'error',
            'vitest/no-alias-methods': 'error',
            'vitest/no-test-prefixes': 'error',
            'vitest/prefer-todo': 'error',

            'vitest/prefer-to-be': 'error',
            'vitest/prefer-to-be-object': 'error',
            'vitest/prefer-to-contain': 'error',
            'vitest/prefer-to-have-length': 'error',
            'vitest/prefer-comparison-matcher': 'error',
            'vitest/prefer-equality-matcher': 'error',
            'vitest/prefer-expect-resolves': 'error',
            'vitest/prefer-expect-type-of': 'error',

            'vitest/prefer-called-times': 'error',
            'vitest/prefer-to-have-been-called-times': 'error',
            'vitest/prefer-mock-promise-shorthand': 'error',
            'vitest/prefer-mock-return-shorthand': 'error',
            'vitest-js/prefer-vi-mocked': 'error',
            'vitest/prefer-import-in-mock': 'error',
        },
    }, {
        files: ['test/integration/render/render.test.ts', 'test/integration/query/query.test.ts'],
        rules: {
            'vitest/valid-title': 'off'
        }
    }]
});
