// Times getOwner over a synthetic monorepo: 2,000 rules and 200,000 paths.
// Usage: node bench.js [path to a codeowners.js to compare against]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Codeowners = require(path.resolve(process.argv[2] || './codeowners.js'));

const TEAMS = 50;
const PACKAGES = 400;

const rules = ['* @org/everyone', '*.md @org/docs', '/.github/ @org/infra'];

for (let p = 0; p < PACKAGES; p++) {
  const team = `@org/team-${p % TEAMS}`;
  rules.push(`/packages/pkg-${p}/ ${team}`);
  rules.push(`/packages/pkg-${p}/src/**/*.test.js ${team} @org/qa`);
  rules.push(`/packages/pkg-${p}/docs/* @org/docs ${team}`);
  rules.push(`packages/pkg-${p}/config/ @org/infra`);
  rules.push(`pkg-${p}-generated.json @org/bots`);
}

const paths = [];

for (let i = 0; paths.length < 200000; i++) {
  const p = i % PACKAGES;
  const depth = i % 5;
  const directories = Array.from({ length: depth }, (_, d) => `dir${(i + d) % 7}`);
  const name = ['index.js', 'a.test.js', 'README.md', 'data.json', 'style.css'][i % 5];
  const area = ['src', 'docs', 'config', 'lib'][i % 4];
  paths.push(['packages', `pkg-${p}`, area, ...directories, name].join('/'));
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codeowners-bench-'));
fs.writeFileSync(path.join(directory, 'CODEOWNERS'), `${rules.join('\n')}\n`);

const heapBefore = process.memoryUsage().heapUsed;
let start = performance.now();
const codeowners = new Codeowners(directory);
const parseMs = performance.now() - start;

start = performance.now();
let owned = 0;
for (const filePath of paths) {
  owned += codeowners.getOwner(filePath).length;
}
const matchMs = performance.now() - start;
const heapMb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;

fs.rmSync(directory, { recursive: true });

console.log(
  `${rules.length} rules, ${paths.length} paths: parse ${parseMs.toFixed(0)} ms, ` +
    `getOwner ${matchMs.toFixed(0)} ms (${((matchMs * 1000) / paths.length).toFixed(1)} µs/path), ` +
    `heap +${heapMb.toFixed(0)} MB, ${owned} owners`,
);
