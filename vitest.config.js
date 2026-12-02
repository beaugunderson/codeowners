const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  test: {
    coverage: {
      provider: 'istanbul',
      include: ['codeowners.js', 'cli.js'],
      thresholds: { lines: 100, functions: 100, statements: 100, branches: 100 },
    },
  },
});
