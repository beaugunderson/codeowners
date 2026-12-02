const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  test: {
    // keep the developer's git config (global excludes, hooks) out of the CLI tests
    // (XDG_CONFIG_HOME also hides the default excludes file, ~/.config/git/ignore)
    env: {
      GIT_CONFIG_GLOBAL: require('node:os').devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      XDG_CONFIG_HOME: require('node:path').join(__dirname, 'no-such-directory'),
    },
    coverage: {
      provider: 'istanbul',
      include: ['codeowners.js', 'cli.js'],
      thresholds: { lines: 100, functions: 100, statements: 100, branches: 100 },
    },
  },
});
