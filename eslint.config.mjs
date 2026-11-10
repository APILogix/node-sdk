import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
    {
        ignores: [
            'dist/**',
            'dist-tests/**',
            'node_modules/**',
            'cubicle/**',
            '.tmp/**',
            'etc/**',
            'docs/**',
            '*.tgz',
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['**/*.ts', '**/*.mts', '**/*.mjs'],
        rules: {
            // Runtime telemetry code intentionally catches-and-continues on
            // host-app hot paths; empty catches are a documented fail-open contract.
            '@typescript-eslint/no-empty-function': 'off',
            // TypeScript's own compiler is the authority on undefined identifiers.
            'no-undef': 'off',
            // Rollout backlog: pre-existing debt tracked as warnings, errors reserved
            // for rules the codebase already satisfies. Tighten after cleanup.
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
            ],
            '@typescript-eslint/no-unsafe-function-type': 'warn',
            '@typescript-eslint/no-this-alias': 'warn',
            'no-useless-assignment': 'warn',
            'no-control-regex': 'off',
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-useless-escape': 'off',
            'prefer-const': 'error',
            'prefer-rest-params': 'error',
            eqeqeq: ['error', 'smart'],
        },
    },
    {
        files: ['scripts/**/*.mjs'],
        rules: {
            '@typescript-eslint/no-require-imports': 'off',
        },
    },
    {
        files: ['tests/**/*.ts'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-non-null-assertion': 'off',
        },
    },
)
