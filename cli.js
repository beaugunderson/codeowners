#!/usr/bin/env node
// @ts-check

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const Codeowners = require('./codeowners.js');

const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.cache']);

const HELP = `Usage: codeowners <command> [options]

Commands:
  audit                  list the owners for all files
  verify <path> <users...>
                         verify users/teams own a specific path
  list <path>            list users/teams that own a specific path

Options:
  -c, --codeowners-filename <name>  CODEOWNERS filename (default: CODEOWNERS)
  -d, --dialect <github|gitlab>     CODEOWNERS syntax (default: detected)
  -h, --help                        show this help

audit options:
  -u, --unowned                     unowned files only
  -w, --width <columns>             filename column width (default: 32)
  -i, --include-ignored             include files ignored by git
`;

const COMMON_OPTIONS = /** @type {const} */ ({
  'codeowners-filename': { type: 'string', short: 'c', default: 'CODEOWNERS' },
  dialect: { type: 'string', short: 'd' },
  help: { type: 'boolean', short: 'h' },
});

const AUDIT_OPTIONS = /** @type {const} */ ({
  ...COMMON_OPTIONS,
  unowned: { type: 'boolean', short: 'u' },
  width: { type: 'string', short: 'w', default: '32' },
  'include-ignored': { type: 'boolean', short: 'i' },
});

/**
 * Filenames and owners come from the repository, so control characters (terminal escape
 * sequences, carriage returns) are escaped before printing.
 * @param {string} text
 */
function printable(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (char) => {
    if (char === '\r') {
      return '\\r';
    }
    return `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
}

/**
 * The absolute path of git from PATH, skipping relative entries. Spawning a bare `git` would let
 * the audited repository supply its own: Windows looks in the working directory first, and a
 * relative PATH entry such as `.` does the same anywhere.
 */
function findGit() {
  // only git.exe on Windows: a .cmd or .bat needs a shell to run
  /* istanbul ignore next */
  const name = process.platform === 'win32' ? 'git.exe' : 'git';

  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) {
      continue;
    }

    const candidate = path.join(directory, name);

    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // not here; keep looking
    }
  }

  return null;
}

/**
 * Files git knows about (tracked, plus untracked files not ignored), relative to `cwd`, or null
 * when git is not installed or `cwd` is not inside a git work tree.
 * @param {string} cwd
 */
function gitFiles(cwd) {
  const git = findGit();

  if (!git) {
    return null;
  }

  try {
    // core.fsmonitor can name a command to run; a repository being audited must not run code
    const output = execFileSync(
      git,
      [
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
      ],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    return [...new Set(output.split('\0').filter(Boolean))];
  } catch {
    return null;
  }
}

/**
 * Every file under `root`, skipping node_modules, .git and .cache. Symlinks are listed, not
 * followed.
 * @param {string} root
 */
function walkFiles(root) {
  const files = [];
  const pending = [''];

  while (pending.length) {
    const relative = /** @type {string} */ (pending.pop());
    let entries;

    try {
      entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const child = relative ? path.join(relative, entry.name) : entry.name;

      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) {
          pending.push(child);
        }
      } else {
        files.push(child);
      }
    }
  }

  return files;
}

/**
 * @param {string[]} args
 * @param {any} options
 * @returns {{values: any, positionals: string[]}}
 */
function parse(args, options) {
  return parseArgs({ args, options, allowPositionals: true, strict: true });
}

/**
 * @param {{values: any}} parsed
 * @param {string} cwd
 */
function load(parsed, cwd) {
  return new Codeowners(cwd, parsed.values['codeowners-filename'], {
    dialect: parsed.values.dialect,
  });
}

/**
 * Runs the CLI and returns its exit code.
 * @param {string[]} argv arguments after the executable and script
 * @param {{cwd?: string, stdout?: (line: string) => void, stderr?: (line: string) => void}} [io]
 */
function main(argv, io = {}) {
  const cwd = io.cwd || process.cwd();
  const out = io.stdout || ((line) => process.stdout.write(`${line}\n`));
  const err = io.stderr || ((line) => process.stderr.write(`${line}\n`));

  const [command, ...args] = argv;

  if (!command || command === '-h' || command === '--help' || command === 'help') {
    out(HELP);
    return 0;
  }

  try {
    if (command === 'audit') {
      const parsed = parse(args, AUDIT_OPTIONS);

      if (parsed.values.help) {
        out(HELP);
        return 0;
      }

      if (parsed.positionals.length) {
        throw new Error(`Unexpected argument: ${parsed.positionals[0]}`);
      }

      const padding = Number(parsed.values.width);

      if (!Number.isInteger(padding) || padding < 0) {
        throw new Error(`--width must be a non-negative integer, got: ${parsed.values.width}`);
      }

      const codeowners = load(parsed, cwd);

      const files = (!parsed.values['include-ignored'] && gitFiles(cwd)) || walkFiles(cwd);

      const relativeFiles = files
        .map((file) => path.relative(codeowners.codeownersDirectory, path.join(cwd, file)))
        .sort();

      for (const file of relativeFiles) {
        const owners = codeowners.getOwner(file);
        const name = printable(file.split(path.sep).join('/'));

        if (parsed.values.unowned) {
          if (!owners.length) {
            out(name);
          }
        } else {
          out(
            `${name.padEnd(padding)}    ${owners.length ? printable(owners.join(' ')) : 'nobody'}`,
          );
        }
      }

      return 0;
    }

    if (command === 'verify') {
      const parsed = parse(args, COMMON_OPTIONS);
      const [checkPath, ...users] = parsed.positionals;

      if (!checkPath || !users.length) {
        throw new Error('Usage: codeowners verify <path> <users...>');
      }

      const owners = load(parsed, cwd).getOwner(checkPath);
      const verified = users.filter((user) => owners.includes(user));

      if (!verified.length) {
        err(`None of the users/teams specified own the path ${printable(checkPath)}`);
        return 1;
      }

      for (const owner of verified) {
        out(`${printable(checkPath)}    ${printable(owner)}`);
      }

      return 0;
    }

    if (command === 'list') {
      const parsed = parse(args, COMMON_OPTIONS);
      const [checkPath] = parsed.positionals;

      if (!checkPath || parsed.positionals.length > 1) {
        throw new Error('Usage: codeowners list <path>');
      }

      for (const owner of load(parsed, cwd).getOwner(checkPath)) {
        out(printable(owner));
      }

      return 0;
    }

    err(`Unknown command: ${printable(command)}\n\n${HELP}`);
    return 1;
  } catch (error) {
    err(printable(/** @type {Error} */ (error).message));
    return 1;
  }
}

module.exports = { main, printable };

// runs in a child process in the "the executable" test, which coverage does not see
/* istanbul ignore if */
if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
