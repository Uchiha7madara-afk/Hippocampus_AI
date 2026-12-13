import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      '.aistudio/**',
      'drizzle/**',
      'benchmarks/**',
      'docs/**',
      'audit-output/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.ts', 'server.ts'],
    rules: {
      // Security-focused static rules
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react-markdown',
              message:
                'Import SafeMarkdown from ./SafeMarkdown instead of react-markdown directly so remote image blocking and URL validation are enforced consistently.',
            },
          ],
        },
      ],
      // Pragmatic TypeScript rules aligned with existing strict-mode codebase
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-control-regex': 'off',
    },
  },
  {
    // SafeMarkdown is the single authorized wrapper around react-markdown
    files: ['src/components/SafeMarkdown.tsx'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Adversarial security tests intentionally construct javascript: payloads to verify rejection
    files: ['tests/**/*.ts'],
    rules: {
      'no-script-url': 'off',
    },
  }
);
