import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { main, printable } from './cli.js';

const temporaryDirectories = [];

function makeTree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeowners-cli-')));
  temporaryDirectories.push(root);

  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(root, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }

  return root;
}

function git(cwd, ...args) {
  execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'ignore' });
}

function run(cwd, ...argv) {
  const stdout = [];
  const stderr = [];
  const code = main(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const PROJECT = {
  CODEOWNERS: '*.js @beaugunderson\ntests/ @mansona\n',
  'index.js': '',
  'tests/index.js': '',
  'build/out.js': '',
  'node_modules/dep/index.js': '',
  '.gitignore': 'build/\nnode_modules/\n',
};

describe('help', () => {
  it.each([[], ['--help'], ['-h'], ['help'], ['audit', '--help']])(
    'prints help for %j',
    (...argv) => {
      const result = run(process.cwd(), ...argv);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Usage: codeowners <command> [options]');
    },
  );

  it('rejects an unknown command', () => {
    const result = run(process.cwd(), 'frobnicate');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Unknown command: frobnicate');
  });

  it('rejects an unknown option', () => {
    const result = run(process.cwd(), 'audit', '--frobnicate');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown option '--frobnicate'");
  });
});

describe('audit', () => {
  it('lists files git knows about, including untracked ones', () => {
    const root = makeTree(PROJECT);
    git(root, 'init');
    git(root, 'add', 'CODEOWNERS', 'index.js', '.gitignore');

    const result = run(root, 'audit');

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        '.gitignore                          nobody',
        'CODEOWNERS                          nobody',
        'index.js                            @beaugunderson',
        'tests/index.js                      @mansona',
      ].join('\n'),
    );
  });

  it('lists only unowned files with --unowned', () => {
    const root = makeTree(PROJECT);
    git(root, 'init');

    const result = run(root, 'audit', '--unowned');

    expect(result.stdout).toBe('.gitignore\nCODEOWNERS');
  });

  it('walks the filesystem with --include-ignored, skipping node_modules', () => {
    const root = makeTree(PROJECT);
    git(root, 'init');

    const result = run(root, 'audit', '-i', '-w', '0');

    expect(result.stdout).toBe(
      [
        '.gitignore    nobody',
        'CODEOWNERS    nobody',
        'build/out.js    @beaugunderson',
        'index.js    @beaugunderson',
        'tests/index.js    @mansona',
      ].join('\n'),
    );
  });

  it('walks the filesystem outside a git repository', () => {
    const root = makeTree({ CODEOWNERS: '* @a\n', 'src/a.js': '', '.cache/x': '' });

    expect(run(root, 'audit', '--width', '0').stdout).toBe('CODEOWNERS    @a\nsrc/a.js    @a');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'skips directories it cannot read',
    () => {
      const root = makeTree({ CODEOWNERS: '* @a\n', 'locked/secret.js': '', 'open.js': '' });
      fs.chmodSync(path.join(root, 'locked'), 0o000);

      try {
        expect(run(root, 'audit', '-w', '0').stdout).toBe('CODEOWNERS    @a\nopen.js    @a');
      } finally {
        fs.chmodSync(path.join(root, 'locked'), 0o755);
      }
    },
  );

  it('lists symlinks without following them', () => {
    const root = makeTree({ CODEOWNERS: '/real/ @real\n/link @link\n', 'real/a.js': '' });
    fs.symlinkSync('real', path.join(root, 'link'));

    expect(run(root, 'audit', '-u').stdout).toBe('CODEOWNERS');
    expect(run(root, 'audit', '-w', '0').stdout).toContain('link    @link');

    git(root, 'init');
    expect(run(root, 'audit', '-w', '0').stdout).toContain('link    @link');
  });

  it('prints paths relative to the CODEOWNERS project root when run in a subdirectory', () => {
    const root = makeTree({ '.github/CODEOWNERS': '/src/ @a\n', 'src/lib/a.js': '', 'b.js': '' });
    git(root, 'init');

    expect(run(path.join(root, 'src'), 'audit', '-w', '0').stdout).toBe('src/lib/a.js    @a');
  });

  it('escapes control characters in file names', () => {
    const root = makeTree({ CODEOWNERS: '* @a\n', 'evil\u001b[31m.js': '', 'cr\r.js': '' });

    expect(run(root, 'audit', '-u', '-i').stdout).toBe('');
    expect(run(root, 'audit', '-w', '0').stdout).toBe(
      'CODEOWNERS    @a\ncr\\r.js    @a\nevil\\x1b[31m.js    @a',
    );
  });

  it('does not run a core.fsmonitor command from the audited repository', () => {
    const root = makeTree({ CODEOWNERS: '* @a\n', 'a.js': '' });
    const marker = path.join(root, 'pwned');
    git(root, 'init');
    git(root, 'config', 'core.fsmonitor', `touch ${JSON.stringify(marker)}; false`);

    // a positive control: plain git runs the hook
    execFileSync('git', ['status'], { cwd: root, stdio: 'ignore' });
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker);

    expect(run(root, 'audit', '-w', '0').stdout).toContain('a.js    @a');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'does not run a git program from the audited repository',
    () => {
      const root = makeTree({ CODEOWNERS: '* @a\n', 'a.js': '' });
      const marker = path.join(root, 'pwned');
      git(root, 'init');
      fs.writeFileSync(path.join(root, 'git'), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`, {
        mode: 0o755,
      });

      const originalPath = process.env.PATH;
      process.env.PATH = `.${path.delimiter}${originalPath}`;

      try {
        // a positive control: a bare `git` resolves to the planted program
        execFileSync('git', ['status'], { cwd: root, stdio: 'ignore' });
        expect(fs.existsSync(marker)).toBe(true);
        fs.rmSync(marker);

        expect(run(root, 'audit', '-w', '0').stdout).toContain('a.js    @a');
        expect(fs.existsSync(marker)).toBe(false);
      } finally {
        process.env.PATH = originalPath;
      }
    },
  );

  it('walks the filesystem when git is not on PATH', () => {
    const root = makeTree({ CODEOWNERS: '* @a\n', 'a.js': '', 'ignored.js': '' });
    git(root, 'init');
    fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.js\n');

    const originalPath = process.env.PATH;
    process.env.PATH = path.join(root, 'no-such-directory');

    try {
      expect(run(root, 'audit', '-u', '-w', '0').stdout).toBe('');
      expect(run(root, 'audit', '-w', '0').stdout).toContain('ignored.js    @a');

      // a directory named git is not the program
      fs.mkdirSync(path.join(root, 'bin', 'git'), { recursive: true });
      process.env.PATH = path.join(root, 'bin');
      expect(run(root, 'audit', '-w', '0').stdout).toContain('ignored.js    @a');

      delete process.env.PATH;
      expect(run(root, 'audit', '-w', '0').stdout).toContain('ignored.js    @a');
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it.each(['abc', '-1', '1.5'])('rejects --width %s', (width) => {
    const result = run(process.cwd(), 'audit', `--width=${width}`);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`--width must be a non-negative integer, got: ${width}`);
  });

  it('rejects extra arguments', () => {
    const result = run(process.cwd(), 'audit', 'src');
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('Unexpected argument: src');
  });

  it('reports a missing CODEOWNERS file', () => {
    const root = makeTree({ 'a.js': '' });
    const result = run(root, 'audit', '-c', 'NO_SUCH_CODEOWNERS');
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('Could not find a NO_SUCH_CODEOWNERS file');
  });

  it('uses the requested dialect', () => {
    const root = makeTree({ CODEOWNERS: 'lib/a.js @a\n', 'src/lib/a.js': '' });

    expect(run(root, 'audit', '-u', '--dialect', 'github').stdout).toBe(
      'CODEOWNERS\nsrc/lib/a.js',
    );
    expect(run(root, 'audit', '-u', '-d', 'gitlab').stdout).toBe('CODEOWNERS');
    expect(run(root, 'audit', '-d', 'svn').stderr).toContain('Unknown dialect "svn"');
  });
});

describe('verify', () => {
  it('prints the matching owners', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a @b @c\n' });
    const result = run(root, 'verify', 'index.js', '@a', '@c', '@z');

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('index.js    @a\nindex.js    @c');
  });

  it('fails when none of the users own the path', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    const result = run(root, 'verify', 'index.js', '@mansona');

    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('None of the users/teams specified own the path index.js');
  });

  it('requires a path and at least one user', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    expect(run(root, 'verify', 'index.js').stderr).toBe(
      'Usage: codeowners verify <path> <users...>',
    );
  });
});

describe('list', () => {
  it('prints the owners of a path', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a @b\n' });
    const result = run(root, 'list', 'index.js');

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('@a\n@b');
  });

  it('prints nothing for an unowned path', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    expect(run(root, 'list', 'README.md')).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('requires exactly one path', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    expect(run(root, 'list').stderr).toBe('Usage: codeowners list <path>');
    expect(run(root, 'list', 'a', 'b').stderr).toBe('Usage: codeowners list <path>');
  });
});

describe('default io', () => {
  it('writes to process.stdout, process.stderr, and uses process.cwd()', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root);

    try {
      expect(main(['list', 'a.js'])).toBe(0);
      expect(main(['list'])).toBe(1);
      expect(stdout).toHaveBeenCalledWith('@a\n');
      expect(stderr).toHaveBeenCalledWith('Usage: codeowners list <path>\n');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      cwd.mockRestore();
    }
  });
});

describe('printable', () => {
  it('escapes C0 and C1 control characters and DEL', () => {
    expect(printable('a\u0000b\tc\u007fd\u009be\r')).toBe('a\\x00b\\x09c\\x7fd\\x9be\\r');
  });
});

describe('the executable', () => {
  it('runs as a script and sets the exit code', () => {
    const root = makeTree({ CODEOWNERS: '*.js @a\n' });
    const cli = path.join(__dirname, 'cli.js');

    expect(execFileSync(cli, ['list', 'x.js'], { cwd: root, encoding: 'utf8' })).toBe('@a\n');

    let error;
    try {
      execFileSync(cli, ['verify', 'x.js', '@b'], { cwd: root, stdio: 'pipe' });
    } catch (caught) {
      error = caught;
    }
    expect(error.status).toBe(1);
    expect(error.stderr.toString()).toBe('None of the users/teams specified own the path x.js\n');
  });
});
