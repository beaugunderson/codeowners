const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const Codeowners = require('./codeowners.js');

function load(contents) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codeowners-5x-'));
  fs.writeFileSync(path.join(directory, 'CODEOWNERS'), contents);
  const codeowners = new Codeowners(directory);
  fs.rmSync(directory, { recursive: true });
  return codeowners;
}

function owns(pattern, filePath) {
  return load(`${pattern} @owner\n`).getOwner(filePath).length > 0;
}

test('matches as 5.1.1 did', () => {
  const cases = [
    ['*', 'README.md', true],
    ['*.js', 'src/lib/index.js', true],
    ['*.js', 'index.jsx', false],
    ['/build/logs/', 'build/logs/a.log', true],
    ['/build/logs/', 'src/build/logs/a.log', false],
    ['apps/', 'src/apps/web/index.js', true],
    ['**/logs', 'deeply/nested/logs/a.log', true],
    ['/apps/github', 'apps/github/index.js', true],
    ['src/**/test', 'src/a/b/test/c.js', true],
    ['docs/*', 'docs/a.md', true],
    ['Docs/', 'docs/a.md', true],
  ];

  for (const [pattern, filePath, expected] of cases) {
    assert.strictEqual(owns(pattern, filePath), expected, `${pattern} vs ${filePath}`);
  }
});

test('uses the last matching pattern', () => {
  const codeowners = load('* @a @b\n/apps/ @octocat\n/apps/github\n');
  assert.deepStrictEqual(codeowners.getOwner('README.md'), ['@a', '@b']);
  assert.deepStrictEqual(codeowners.getOwner('apps/web/x.js'), ['@octocat']);
  assert.deepStrictEqual(codeowners.getOwner('apps/github/x.js'), []);
});

test('accepts absolute and ./ paths without throwing', () => {
  const codeowners = load('*.js @a\n');
  assert.deepStrictEqual(codeowners.getOwner(__filename), ['@a']);
  assert.deepStrictEqual(codeowners.getOwner('./index.js'), ['@a']);
});

test('matches hostile patterns quickly', () => {
  const deep = (n) => Array(n).fill('a').join('/');
  const cases = [
    [`${'*a'.repeat(12)}*b`, 'a'.repeat(2000)],
    [`${'?*'.repeat(12)}b`, 'a'.repeat(2000)],
    ['**/a/**/a/**/a/**/a/**/a/**/a/**/a/**/a/b', deep(1000)],
    ['**/a/**/a/**/a/b', deep(1000)],
    ['**/a/**/a/b', deep(300)],
  ];

  for (const [pattern, filePath] of cases) {
    const codeowners = load(`${pattern} @owner\n`);
    const start = performance.now();
    codeowners.getOwner(filePath);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1000, `${pattern} took ${elapsed.toFixed(0)} ms`);
  }
});

test('skips patterns with more than two ** segments', () => {
  assert.strictEqual(owns('**/a/**/b', 'x/a/y/b'), true);
  assert.strictEqual(owns('**/a/**/b/**', 'x/a/y/b/z'), false);
});
