import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import Codeowners from './codeowners.js';

const temporaryDirectories = [];

function makeTree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeowners-test-')));
  temporaryDirectories.push(root);

  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(root, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (contents === null) {
      fs.mkdirSync(filePath);
    } else {
      fs.writeFileSync(filePath, contents);
    }
  }

  return root;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function matches(dialect, pattern, filePath) {
  return Codeowners.parse(`${pattern} @owner`, { dialect }).getOwner(filePath).length > 0;
}

describe('github patterns', () => {
  // Each case is [pattern, path, matches]. Examples are from GitHub's "About code owners" docs
  // and the gitlignore pattern rules they build on.
  it.each([
    ['*', 'README.md', true],
    ['*', 'deeply/nested/file.js', true],
    ['*.js', 'index.js', true],
    ['*.js', 'src/lib/index.js', true],
    ['*.js', 'index.jsx', false],
    ['*.js', 'index.js/inside.txt', false],
    ['/build/logs/', 'build/logs/a.log', true],
    ['/build/logs/', 'build/logs/2026/a.log', true],
    ['/build/logs/', 'src/build/logs/a.log', false],
    ['docs/*', 'docs/getting-started.md', true],
    ['docs/*', 'docs/build-app/troubleshooting.md', false],
    ['docs/*', 'src/docs/getting-started.md', false],
    ['apps/', 'apps/web/index.js', true],
    ['apps/', 'src/apps/web/index.js', true],
    ['apps/', 'myapps/index.js', false],
    ['/docs/', 'docs/a/b/c.md', true],
    ['/docs/', 'src/docs/a.md', false],
    ['**/logs', 'logs/a.log', true],
    ['**/logs', 'build/logs/a.log', true],
    ['**/logs', 'deeply/nested/logs/x/y.log', true],
    ['**/logs', 'build/logsx/a.log', false],
    ['/apps/github', 'apps/github', true],
    ['/apps/github', 'apps/github/index.js', true],
    ['/apps/github', 'apps/githubber/index.js', false],
    ['/*', 'README.md', true],
    ['/*', 'src/index.js', false],
    ['src/**/test', 'src/test/a.js', true],
    ['src/**/test', 'src/a/b/test/c.js', true],
    ['src/**/test', 'lib/src/test/a.js', false],
    ['foo/**', 'foo/a/b.js', true],
    ['foo/**/*.md', 'foo/a.md', true],
    ['foo/**/*.md', 'foo/a/b/c.md', true],
    ['a**b', 'aXXb', true],
    ['a**b', 'a/b', false],
    ['a?c', 'abc', true],
    ['a?c', 'abbc', false],
    ['a?c', 'a/c', false],
    ['.github/', '.github/CODEOWNERS', true],
    ['*.md', '.hidden.md', true],
    ['[ab].js', 'a.js', false],
    ['[ab].js', '[ab].js', true],
    ['\\*.js', '*.js', true],
    ['\\*.js', 'index.js', false],
    ['\\#notes', '#notes', true],
    ['path\\ with\\ spaces/', 'path with spaces/a.md', true],
    ['Docs/', 'docs/a.md', false],
    ['docs/', 'Docs/a.md', false],
    ['ünïcode/*.md', 'ünïcode/a.md', true],
  ])('%s matching %s: %s', (pattern, filePath, expected) => {
    expect(matches('github', pattern, filePath)).toBe(expected);
  });

  it('follows the GitHub docs example file', () => {
    const codeowners = Codeowners.parse(`
# This is a comment.
*       @global-owner1 @global-owner2
*.js    @js-owner #This is an inline comment.
*.go docs@example.com
*.txt @octo-org/octocats
/build/logs/ @doctocat
docs/* docs@example.com
apps/ @octocat
/scripts/ @doctocat @octocat
/apps/ @octocat
/apps/github
`);

    expect(codeowners.getOwner('README.md')).toEqual(['@global-owner1', '@global-owner2']);
    expect(codeowners.getOwner('src/index.js')).toEqual(['@js-owner']);
    expect(codeowners.getOwner('main.go')).toEqual(['docs@example.com']);
    expect(codeowners.getOwner('notes.txt')).toEqual(['@octo-org/octocats']);
    expect(codeowners.getOwner('build/logs/a.log')).toEqual(['@doctocat']);
    expect(codeowners.getOwner('docs/intro.md')).toEqual(['docs@example.com']);
    expect(codeowners.getOwner('docs/nested/intro.md')).toEqual([
      '@global-owner1',
      '@global-owner2',
    ]);
    expect(codeowners.getOwner('scripts/deploy.sh')).toEqual(['@doctocat', '@octocat']);
    expect(codeowners.getOwner('apps/web/index.html')).toEqual(['@octocat']);
    expect(codeowners.getOwner('apps/github/index.html')).toEqual([]);
  });

  it('uses the last matching pattern', () => {
    const codeowners = Codeowners.parse('*.js @first\nsrc/ @second\n');
    expect(codeowners.getOwner('src/a.js')).toEqual(['@second']);
    expect(codeowners.getOwner('lib/a.js')).toEqual(['@first']);
  });

  it('returns nothing for unowned paths', () => {
    expect(Codeowners.parse('/src/ @a').getOwner('lib/a.js')).toEqual([]);
  });

  it('returns a copy of the owners', () => {
    const codeowners = Codeowners.parse('* @a @b');
    codeowners.getOwner('x').pop();
    expect(codeowners.getOwner('x')).toEqual(['@a', '@b']);
  });

  it('reads inline comments without treating them as owners', () => {
    const codeowners = Codeowners.parse('*.js @a @b # owned by @c\n');
    expect(codeowners.getOwner('a.js')).toEqual(['@a', '@b']);
    expect(codeowners.ownerEntries[0].comment).toBe('owned by @c');
  });

  it('keeps # inside a pattern', () => {
    expect(Codeowners.parse('issue#12.md @a').getOwner('issue#12.md')).toEqual(['@a']);
  });

  it('skips negated patterns, which GitHub rejects', () => {
    const codeowners = Codeowners.parse('* @a\n!*.md @b\n');
    expect(codeowners.ownerEntries).toHaveLength(1);
    expect(codeowners.getOwner('README.md')).toEqual(['@a']);
  });

  it('skips a pattern that is only slashes', () => {
    expect(Codeowners.parse('/ @a\n// @b\n').ownerEntries).toEqual([]);
  });

  it('handles CRLF, CR, a byte order mark, tabs, and surrounding whitespace', () => {
    const codeowners = Codeowners.parse('﻿*.js\t@a\r\n  *.md   @b  \r*.txt @c\n');
    expect(codeowners.getOwner('a.js')).toEqual(['@a']);
    expect(codeowners.getOwner('a.md')).toEqual(['@b']);
    expect(codeowners.getOwner('a.txt')).toEqual(['@c']);
  });

  it('normalizes the queried path', () => {
    const codeowners = Codeowners.parse('/src/ @a');
    expect(codeowners.getOwner('./src/a.js')).toEqual(['@a']);
    expect(codeowners.getOwner('/src/a.js')).toEqual(['@a']);
    expect(codeowners.getOwner('src/')).toEqual(['@a']);
    expect(codeowners.getOwner('././src//')).toEqual(['@a']);
  });

  it.runIf(process.platform === 'win32')('accepts backslash paths on Windows', () => {
    const codeowners = Codeowners.parse('/src/lib/ @a');
    expect(codeowners.getOwner('src\\lib\\a.js')).toEqual(['@a']);
    expect(codeowners.getOwner('.\\src\\lib\\')).toEqual(['@a']);
  });

  it('lists entries from the last line to the first', () => {
    const codeowners = Codeowners.parse('# comment\n* @a\n\n*.js @b\n');
    expect(codeowners.ownerEntries.map((entry) => [entry.path, entry.line])).toEqual([
      ['*.js', 4],
      ['*', 2],
    ]);
    expect(codeowners.ownerEntries[0].match('lib/a.js')).toBe(true);
    expect(codeowners.ownerEntries[0].match('lib/a.md')).toBe(false);
    expect(codeowners.ownerEntries[0].section).toBeUndefined();
  });

  it('treats [Section] lines as patterns when the dialect is github', () => {
    const codeowners = Codeowners.parse('[docs] @a', { dialect: 'github' });
    expect(codeowners.getOwner('[docs]')).toEqual(['@a']);
  });

  it('matches hostile patterns in linear time', () => {
    const longName = 'a'.repeat(20000);
    const deepPath = Array.from({ length: 2000 }, () => 'a').join('/');

    const start = performance.now();
    expect(matches('github', `${'*a'.repeat(50)}*b`, longName)).toBe(false);
    expect(matches('github', `${'**/a/'.repeat(50)}b`, deepPath)).toBe(false);
    expect(matches('gitlab', `${'*a'.repeat(50)}*b`, longName)).toBe(false);
    expect(matches('gitlab', `${'/**/a'.repeat(50)}/b`, deepPath)).toBe(false);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('gitlab patterns', () => {
  // Examples are from GitLab's CODEOWNERS syntax reference.
  it.each([
    ['*', 'a/b/c.rb', true],
    ['/README.md', 'README.md', true],
    ['/README.md', 'internal/README.md', false],
    ['README.md', 'app/lib/README.md', true],
    ['internal/README.md', 'docs/api/internal/README.md', true],
    ['/docs/', 'docs/api/index.md', true],
    ['/docs/*.md', 'docs/a.md', true],
    ['/docs/*.md', 'docs/api/a.md', false],
    ['/docs/index.*', 'docs/index.html', true],
    ['/docs/*spec*', 'docs/qa_specs.rb', true],
    ['/docs/*/README.md', 'docs/api/README.md', true],
    ['/docs/*/README.md', 'docs/README.md', false],
    ['/docs/**/index.md', 'docs/index.md', true],
    ['/docs/**/index.md', 'docs/api/graphql/index.md', true],
    ['/docs/**', 'docs/index.md', true],
    ['/docs/**', 'docs/api/index.md', false],
    ['docs', 'docs', true],
    ['docs', 'docs/a.md', false],
    ['x[ab].rb', 'xa.rb', true],
    ['x[ab].rb', 'xc.rb', false],
    ['x[!ab].rb', 'xc.rb', true],
    ['x[^ab].rb', 'xa.rb', false],
    ['x[a-c].rb', 'xb.rb', true],
    ['x[a-c].rb', 'xd.rb', false],
    ['x[]a].rb', 'x].rb', true],
    ['x[a-].rb', 'x-.rb', true],
    ['x[\\]].rb', 'x].rb', true],
    ['x[\\a-\\c].rb', 'xb.rb', true],
    ['x[ab.rb', 'x[ab.rb', true],
    ['x[ab].rb', 'x/a.rb', false],
    ['*.rb', '.hidden.rb', true],
    ['path\\ with\\ spaces/*.md', 'path with spaces/a.md', true],
    ['\\#notes', '#notes', true],
  ])('%s matching %s: %s', (pattern, filePath, expected) => {
    expect(matches('gitlab', pattern, filePath)).toBe(expected);
  });

  it('anchors relative paths differently from github', () => {
    expect(matches('github', 'internal/README.md', 'docs/internal/README.md')).toBe(false);
    expect(matches('gitlab', 'internal/README.md', 'docs/internal/README.md')).toBe(true);
  });

  it('combines the last match from each section', () => {
    const codeowners = Codeowners.parse(`
* @admin

[README Owners]
README.md @user1 @user2
internal/README.md @user4

[README other owners]
README.md @user3
`);

    expect(codeowners.getOwner('README.md')).toEqual(['@admin', '@user1', '@user2', '@user3']);
    expect(codeowners.getOwner('internal/README.md')).toEqual(['@admin', '@user4', '@user3']);
    expect(codeowners.getOwner('src/index.rb')).toEqual(['@admin']);
  });

  it('applies section default owners', () => {
    const codeowners = Codeowners.parse(`
[Documentation] @docs-team
docs/
README.md

[Database] @database-team @agarcia
model/db/
model/db/database-setup.md @docs-team
`);

    expect(codeowners.getOwner('docs/a.md')).toEqual(['@docs-team']);
    expect(codeowners.getOwner('model/db/schema.rb')).toEqual(['@database-team', '@agarcia']);
    expect(codeowners.getOwner('model/db/database-setup.md')).toEqual(['@docs-team']);
  });

  it('reads optional sections, approval counts, and default owners', () => {
    const codeowners = Codeowners.parse(`
[Required]
*.md @a
^[Optional]
*.go @b
[Approvals][2] @group @group/sub
*.rb
^[Mixed]
*.py @c
[mixed]
*.ts @d
`);

    expect(codeowners.sections).toEqual([
      { name: 'codeowners', optional: false, approvals: 0, defaultOwners: [] },
      { name: 'Required', optional: false, approvals: 0, defaultOwners: [] },
      { name: 'Optional', optional: true, approvals: 0, defaultOwners: [] },
      {
        name: 'Approvals',
        optional: false,
        approvals: 2,
        defaultOwners: ['@group', '@group/sub'],
      },
      { name: 'Mixed', optional: false, approvals: 0, defaultOwners: [] },
    ]);

    expect(codeowners.getOwner('a.rb')).toEqual(['@group', '@group/sub']);
    expect(codeowners.getOwner('a.ts')).toEqual(['@d']);
    expect(codeowners.ownerEntries.find((entry) => entry.path === '*.ts').section).toBe('Mixed');
  });

  it('suppresses a section for excluded paths', () => {
    const codeowners = Codeowners.parse(`
* @default-owner
!pom.xml
!*.lock

[Ruby]
*.rb @ruby-team
!/config/**/*.rb
/config/routes.rb @ops

[Config]
/config/ @ops-team
`);

    expect(codeowners.getOwner('pom.xml')).toEqual([]);
    expect(codeowners.getOwner('Gemfile.lock')).toEqual([]);
    expect(codeowners.getOwner('app/user.rb')).toEqual(['@default-owner', '@ruby-team']);
    expect(codeowners.getOwner('config/routes.rb')).toEqual(['@default-owner', '@ops-team']);

    const exclusion = codeowners.ownerEntries.find((entry) => entry.path === '!pom.xml');
    expect(exclusion.exclusion).toBe(true);
    expect(exclusion.usernames).toEqual([]);
  });

  it('lets a later entry with the same pattern replace an exclusion', () => {
    const codeowners = Codeowners.parse('[S]\n!*.md\n*.md @a\n');
    expect(codeowners.getOwner('README.md')).toEqual(['@a']);
  });

  it('reads owners anywhere on the line, including after #', () => {
    const codeowners = Codeowners.parse('[S]\nREADME.md @a not-an-owner # cc @b me@example.com\n');
    expect(codeowners.getOwner('README.md')).toEqual(['@a', '@b', 'me@example.com']);
  });

  it('accepts roles and rejects malformed references', () => {
    const codeowners = Codeowners.parse('[S]\na @@maintainer @ a@ @b@ x@y@z @org/team-1\n');
    expect(codeowners.getOwner('a')).toEqual(['@@maintainer', '@org/team-1']);
  });

  it('skips unparsable section headers', () => {
    const codeowners = Codeowners.parse('[S]\n* @a\n[]\n^[\n*.md @b\n');
    expect(codeowners.sections.map((section) => section.name)).toEqual(['codeowners', 'S']);
    expect(codeowners.getOwner('a.md')).toEqual(['@b']);
  });

  it('reads a line opening with [Name] as a section header, as GitLab does', () => {
    const codeowners = Codeowners.parse('[S] @a\n*.md\n[ab].rb @b\n*.rb\n^[opt] junk\n*.go @c\n');
    expect(codeowners.sections.map((section) => [section.name, section.optional])).toEqual([
      ['codeowners', false],
      ['S', false],
      ['ab', false],
      ['opt', true],
    ]);
    expect(codeowners.getOwner('a.rb')).toEqual([]);
    expect(codeowners.getOwner('a.go')).toEqual(['@c']);
  });

  it('leaves an entry with no owners and no section default unowned', () => {
    const codeowners = Codeowners.parse('[S]\n* @a\n/vendor/\n');
    expect(codeowners.getOwner('vendor/lib.js')).toEqual([]);
  });

  it('is detected from section headers', () => {
    expect(Codeowners.parse('[Docs] @a\n*.md\n').dialect).toBe('gitlab');
    expect(Codeowners.parse('# [Docs] @a\n*.md @a\n').dialect).toBe('github');
  });
});

describe('the entry index', () => {
  // A seeded random number generator (mulberry32), so failures reproduce.
  function random(seed) {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const NAMES = ['src', 'lib', 'docs', 'a', 'b', 'index.js', 'README.md', 'x.md', '.github'];
  const GLOBS = ['*', '**', '*.md', 'a*', '?', 'x[ab]', '*.js'];

  function randomPattern(next) {
    const length = 1 + Math.floor(next() * 4);
    const parts = Array.from({ length }, () =>
      next() < 0.6
        ? NAMES[Math.floor(next() * NAMES.length)]
        : GLOBS[Math.floor(next() * GLOBS.length)],
    );
    const prefix = next() < 0.4 ? '/' : '';
    const suffix = next() < 0.3 ? '/' : '';
    const negation = next() < 0.1 ? '!' : '';
    return `${negation}${prefix}${parts.join('/')}${suffix}`;
  }

  // Scans every entry, newest first, without the index.
  function bruteForce(codeowners, filePath) {
    const owners = [];
    for (const section of codeowners.sections) {
      const entries = codeowners.ownerEntries.filter(
        (entry) => (entry.section || 'codeowners') === section.name,
      );
      if (entries.some((entry) => entry.exclusion && entry.match(filePath))) {
        continue;
      }
      const winner = entries.find((entry) => !entry.exclusion && entry.match(filePath));
      for (const owner of winner ? winner.usernames : []) {
        if (!owners.includes(owner)) {
          owners.push(owner);
        }
      }
    }
    return owners;
  }

  it.each(['github', 'gitlab'])('agrees with a full scan (%s)', (dialect) => {
    const next = random(dialect === 'github' ? 1 : 2);

    for (let file = 0; file < 200; file++) {
      const lines = [];
      for (let line = 0; line < 30; line++) {
        if (dialect === 'gitlab' && next() < 0.1) {
          lines.push(`[Section ${Math.floor(next() * 3)}] @default`);
        } else {
          lines.push(`${randomPattern(next)} @owner-${line}`);
        }
      }

      const codeowners = Codeowners.parse(lines.join('\n'), { dialect });

      for (let query = 0; query < 50; query++) {
        const depth = 1 + Math.floor(next() * 4);
        const filePath = Array.from(
          { length: depth },
          () => NAMES[Math.floor(next() * NAMES.length)],
        ).join('/');

        expect(codeowners.getOwner(filePath), `${filePath}\n${lines.join('\n')}`).toEqual(
          bruteForce(codeowners, filePath),
        );
      }
    }
  });
});

describe('Codeowners.parse', () => {
  it('rejects an unknown dialect', () => {
    expect(() => Codeowners.parse('* @a', { dialect: 'svn' })).toThrow(
      'Unknown dialect "svn", expected one of: github, gitlab',
    );
  });
});

describe('finding the CODEOWNERS file', () => {
  it.each([
    ['.github/CODEOWNERS', 'github'],
    ['.gitlab/CODEOWNERS', 'gitlab'],
    ['.bitbucket/CODEOWNERS', 'github'],
    ['docs/CODEOWNERS', 'github'],
    ['CODEOWNERS', 'github'],
  ])('finds %s', (location, dialect) => {
    const root = makeTree({ [location]: '/src/ @a\n', 'src/deep/file.js': '' });
    const codeowners = new Codeowners(path.join(root, 'src', 'deep'));

    expect(codeowners.codeownersFilePath).toBe(path.join(root, location));
    expect(codeowners.codeownersDirectory).toBe(root);
    expect(codeowners.dialect).toBe(dialect);
    expect(codeowners.getOwner('src/deep/file.js')).toEqual(['@a']);
  });

  it('prefers .github/ to the root and the root to docs/', () => {
    const root = makeTree({
      'docs/CODEOWNERS': '* @docs',
      CODEOWNERS: '* @root',
      '.github/CODEOWNERS': '* @github',
    });

    expect(new Codeowners(root).getOwner('a')).toEqual(['@github']);
    fs.rmSync(path.join(root, '.github'), { recursive: true });
    expect(new Codeowners(root).getOwner('a')).toEqual(['@root']);
  });

  it('uses the nearest file when walking up', () => {
    const root = makeTree({ CODEOWNERS: '* @outer', 'inner/CODEOWNERS': '* @inner' });
    expect(new Codeowners(path.join(root, 'inner')).getOwner('a')).toEqual(['@inner']);
  });

  it('defaults to the current directory', () => {
    const codeowners = new Codeowners();
    expect(codeowners.codeownersFilePath).toBe(path.join(__dirname, 'CODEOWNERS'));
    expect(codeowners.getOwner('codeowners.js')).toEqual(['@beaugunderson']);
  });

  it('accepts a custom file name', () => {
    const root = makeTree({ CODEKEEPERS: '* @keeper' });
    expect(new Codeowners(root, 'CODEKEEPERS').getOwner('a')).toEqual(['@keeper']);
  });

  it('throws when there is no file', () => {
    const root = makeTree({});
    expect(() => new Codeowners(root, 'NO_SUCH_CODEOWNERS')).toThrow(
      'Could not find a NO_SUCH_CODEOWNERS file',
    );
  });

  it('throws when the name is cased differently', () => {
    const root = makeTree({ '.github/codeowners': '* @a' });
    expect(() => new Codeowners(root)).toThrow(
      `Found a CODEOWNERS file but its name is cased differently: ${path.join(
        root,
        '.github',
        'codeowners',
      )}`,
    );
  });

  it('throws when CODEOWNERS is a directory', () => {
    const root = makeTree({ CODEOWNERS: null });
    expect(() => new Codeowners(root)).toThrow(
      `Found a CODEOWNERS but it's a directory: ${path.join(root, 'CODEOWNERS')}`,
    );
  });

  it('honors an explicit dialect', () => {
    const root = makeTree({ '.gitlab/CODEOWNERS': 'internal/a.js @a' });
    const codeowners = new Codeowners(root, 'CODEOWNERS', { dialect: 'github' });
    expect(codeowners.dialect).toBe('github');
    expect(codeowners.getOwner('src/internal/a.js')).toEqual([]);
  });

  it('rejects an unknown dialect', () => {
    const root = makeTree({ CODEOWNERS: '* @a' });
    expect(() => new Codeowners(root, 'CODEOWNERS', { dialect: 'svn' })).toThrow(
      'Unknown dialect "svn"',
    );
  });

  it('resolves absolute paths against the project root', () => {
    const root = makeTree({ CODEOWNERS: '/src/ @a' });
    const codeowners = new Codeowners(root);

    expect(codeowners.getOwner(path.join(root, 'src', 'a.js'))).toEqual(['@a']);
    expect(codeowners.getOwner(path.join(path.dirname(root), 'src', 'a.js'))).toEqual([]);
    expect(codeowners.getOwner(path.dirname(root))).toEqual([]);
  });
});
