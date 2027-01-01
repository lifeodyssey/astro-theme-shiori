import antfu from '@antfu/eslint-config'

export default antfu(
  {
    typescript: true,
    astro: true,
    unocss: true,
  },
  {
    // `@antfu/eslint-config` with ESLint 10 runs TS-aware unused-imports checks
    // that false-positive on plain JavaScript `.mjs` modules. Keep standard
    // JS `no-unused-vars` enabled for `.mjs` files instead.
    files: ['**/*.mjs'],
    rules: {
      'unused-imports/no-unused-vars': 'off',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
)
