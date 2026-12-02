// @ts-check

const fs = require('node:fs');
const path = require('node:path');

// Searched in this order in each directory, walking up from the starting directory. GitHub
// checks .github/, the root, then docs/; GitLab checks the root, docs/, then .gitlab/;
// Bitbucket uses .bitbucket/.
const LOCATIONS = ['.github', '.gitlab', '.bitbucket', '', 'docs'];

const DIALECTS = ['github', 'gitlab'];

// Matches a GitLab section header: optional `^`, `[Name]`, optional `[approvals]`, optional
// default owners. Each part is bounded by a distinct character, so it cannot backtrack.
const SECTION_HEADER = /^(\^)?\[([^\]]+)\](?:\[\s*(\d+)\s*\])?(?:\s+(.*))?$/;

const DEFAULT_SECTION = 'codeowners';

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

// Pattern tokens. A compiled segment is an array of tokens; a compiled path is an array of
// compiled segments and GLOBSTARs.
const STAR = Symbol('*');
const ANY = Symbol('?');
const GLOBSTAR = Symbol('**');

/**
 * Splits a line on unescaped whitespace. Backslash escapes stay in the tokens so the pattern
 * compiler can tell `\*` (a literal star) from `*`.
 * @param {string} line
 */
function tokenize(line) {
  const tokens = [];
  let current = '';

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '\\' && i + 1 < line.length) {
      current += char + line[i + 1];
      i++;
    } else if (char === ' ' || char === '\t' || char === '\f' || char === '\v') {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}

/**
 * Parses a `[...]` character class starting at `start` (the index of `[`). Returns null when
 * there is no closing bracket, in which case the `[` is a literal.
 * @param {string} glob
 * @param {number} start
 */
function parseClass(glob, start) {
  let i = start + 1;
  let negated = false;

  if (glob[i] === '!' || glob[i] === '^') {
    negated = true;
    i++;
  }

  /** @type {Array<[string, string]>} */
  const ranges = [];
  let first = true;

  while (i < glob.length && (glob[i] !== ']' || first)) {
    first = false;

    let low = glob[i];
    if (low === '\\' && i + 1 < glob.length) {
      i++;
      low = glob[i];
    }
    i++;

    let high = low;
    if (glob[i] === '-' && i + 1 < glob.length && glob[i + 1] !== ']') {
      i++;
      high = glob[i];
      if (high === '\\' && i + 1 < glob.length) {
        i++;
        high = glob[i];
      }
      i++;
    }

    ranges.push([low, high]);
  }

  if (i >= glob.length) {
    return null;
  }

  return { token: { negated, ranges }, end: i };
}

/**
 * Compiles one path segment (no slashes) into tokens. Consecutive stars collapse into one, which
 * keeps matching fast and means `**` inside a segment behaves like `*`, as in gitignore.
 * @param {string} glob
 * @param {boolean} classes whether `[...]` is a character class (GitLab) or literal (GitHub)
 */
function compileSegment(glob, classes) {
  /** @type {Array<string | symbol | {negated: boolean, ranges: Array<[string, string]>}>} */
  const tokens = [];

  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];

    if (char === '\\' && i + 1 < glob.length) {
      i++;
      tokens.push(glob[i]);
    } else if (char === '*') {
      if (tokens[tokens.length - 1] !== STAR) {
        tokens.push(STAR);
      }
    } else if (char === '?') {
      tokens.push(ANY);
    } else if (char === '[' && classes) {
      const parsed = parseClass(glob, i);
      if (parsed) {
        tokens.push(parsed.token);
        i = parsed.end;
      } else {
        tokens.push(char);
      }
    } else {
      tokens.push(char);
    }
  }

  return tokens;
}

/** @param {Array<unknown>} tokens */
function hasWildcard(tokens) {
  return tokens.some((token) => typeof token !== 'string');
}

/**
 * Whether a non-star token matches one character (wildcardMatch handles STAR itself).
 * @param {string | symbol | {negated: boolean, ranges: Array<[string, string]>}} token
 * @param {string} char
 */
function tokenMatchesChar(token, char) {
  if (typeof token === 'string') {
    return token === char;
  }

  if (typeof token === 'symbol') {
    return token === ANY;
  }

  const inRange = token.ranges.some(([low, high]) => char >= low && char <= high);
  return inRange !== token.negated;
}

/**
 * Wildcard matching with a single backtrack point. A star absorbs one more element each time a
 * later token fails, so the worst case is (pattern length × input length) steps, with no
 * exponential blowup however the pattern is written.
 *
 * Used twice: within a segment (elements are characters, STAR is the wildcard) and across a
 * path (elements are segments, GLOBSTAR is the wildcard).
 * @template T, E
 * @param {Array<T>} pattern
 * @param {ArrayLike<E>} input
 * @param {T} wildcard
 * @param {(token: T, element: E) => boolean} matchesOne
 */
function wildcardMatch(pattern, input, wildcard, matchesOne) {
  let p = 0;
  let i = 0;
  let starP = -1;
  let starI = 0;

  while (i < input.length) {
    if (p < pattern.length && pattern[p] === wildcard) {
      starP = p;
      starI = i;
      p++;
    } else if (p < pattern.length && matchesOne(pattern[p], input[i])) {
      p++;
      i++;
    } else if (starP !== -1) {
      p = starP + 1;
      starI++;
      i = starI;
    } else {
      return false;
    }
  }

  while (p < pattern.length && pattern[p] === wildcard) {
    p++;
  }

  return p === pattern.length;
}

/**
 * @param {Array<any>} tokens
 * @param {string} segment
 */
function segmentMatches(tokens, segment) {
  return wildcardMatch(tokens, segment, STAR, tokenMatchesChar);
}

/**
 * @param {Array<any>} segments
 * @param {Array<string>} pathSegments
 */
function pathMatches(segments, pathSegments) {
  return wildcardMatch(segments, pathSegments, GLOBSTAR, segmentMatches);
}

/** @param {Array<any>} segments */
function collapseGlobstars(segments) {
  return segments.filter((segment, i) => segment !== GLOBSTAR || segments[i - 1] !== GLOBSTAR);
}

/**
 * GitHub follows gitignore rules, minus `!` negation and `[ ]` character ranges:
 * - a pattern with a slash at the start or in the middle is anchored to the repository root,
 *   otherwise it matches at any depth
 * - a pattern that names a directory owns everything inside it, but a trailing wildcard does
 *   not recurse: `docs/*` owns `docs/a.md` and not `docs/sub/b.md`
 * @param {string} pattern
 */
function compileGithub(pattern) {
  let glob = pattern;
  let directory = false;

  while (glob.endsWith('/')) {
    directory = true;
    glob = glob.slice(0, -1);
  }

  const anchored = glob.includes('/');

  while (glob.startsWith('/')) {
    glob = glob.slice(1);
  }

  if (!glob) {
    return null;
  }

  const segments = glob
    .split('/')
    .map((segment) => (segment === '**' ? GLOBSTAR : compileSegment(segment, false)));

  if (!anchored) {
    segments.unshift(GLOBSTAR);
  }

  const last = segments[segments.length - 1];

  if (directory || (last !== GLOBSTAR && !hasWildcard(/** @type {Array<unknown>} */ (last)))) {
    segments.push(GLOBSTAR);
  }

  return collapseGlobstars(segments);
}

/**
 * GitLab matches with Ruby's File.fnmatch (FNM_PATHNAME | FNM_DOTMATCH) after normalizing:
 * - `*` alone becomes `/**\/*`
 * - a pattern without a leading slash matches at any depth
 * - a trailing slash owns the directory's contents
 * A path only matches entries that match it in full: `docs` owns a file named docs, not the
 * contents of a docs directory. A trailing `/**` matches one level, like `*`.
 * @param {string} pattern
 */
function normalizeGitlab(pattern) {
  let glob = pattern === '*' ? '/**/*' : pattern;

  if (!glob.startsWith('/')) {
    glob = `/**/${glob}`;
  }

  if (glob.endsWith('/')) {
    glob = `${glob}**/*`;
  }

  return glob;
}

/** @param {string} pattern */
function compileGitlab(pattern) {
  const parts = normalizeGitlab(pattern).slice(1).split('/');

  const segments = parts.map((segment, i) =>
    segment === '**' && i < parts.length - 1 ? GLOBSTAR : compileSegment(segment, true),
  );

  return collapseGlobstars(segments);
}

/** @param {string} token */
function isReference(token) {
  // @user, @group/subgroup, @@role, or an email address
  return /^@@?[\w.\-/]+$/.test(token) || /^[^@\s]+@[^@\s]+$/.test(token);
}

/**
 * @typedef {object} OwnerEntry
 * @property {string} path the pattern as written in the file
 * @property {string[]} usernames the owners listed for the pattern
 * @property {(filePath: string) => boolean} match
 * @property {number} line 1-based line number in the file
 * @property {string} [comment] inline comment text after `#` (GitHub)
 * @property {string} [section] GitLab section name
 * @property {boolean} [exclusion] GitLab `!pattern` exclusion
 */

/**
 * @param {string} contents
 * @returns {'github' | 'gitlab'}
 */
function detectDialect(contents) {
  for (const raw of contents.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith('#') && SECTION_HEADER.test(line)) {
      return 'gitlab';
    }
  }

  return 'github';
}

/** @param {string} filePath */
function normalizeRelative(filePath) {
  // the Windows branch runs in the windows-latest CI job
  /* istanbul ignore next */
  let normalized = path.sep === '\\' ? filePath.replace(/\\/g, '/') : filePath;

  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }

  let start = 0;
  while (normalized[start] === '/') {
    start++;
  }

  let end = normalized.length;
  while (end > start && normalized[end - 1] === '/') {
    end--;
  }

  return normalized.slice(start, end);
}

class Ruleset {
  /** @type {EntryIndex[]} */
  #indexes;

  /**
   * @param {string} contents
   * @param {'github' | 'gitlab'} dialect
   */
  constructor(contents, dialect) {
    this.dialect = dialect;

    const gitlab = dialect === 'gitlab';

    /** @type {Map<string, {name: string, defaultOwners: string[], optional: boolean, approvals: number, entries: Map<string, OwnerEntry & {segments: Array<any>}>}>} */
    const sections = new Map();

    const addSection = (/** @type {string} */ name) => {
      const key = name.toLowerCase();
      if (!sections.has(key)) {
        sections.set(key, {
          name,
          defaultOwners: [],
          optional: true,
          approvals: 0,
          entries: new Map(),
        });
      }
      return /** @type {any} */ (sections.get(key));
    };

    let section = addSection(DEFAULT_SECTION);
    section.optional = false;

    const lines = (contents.startsWith(BYTE_ORDER_MARK) ? contents.slice(1) : contents).split(
      /\r\n|\r|\n/,
    );

    lines.forEach((raw, index) => {
      const line = raw.trim();

      if (!line || line.startsWith('#')) {
        return;
      }

      if (gitlab) {
        const header = SECTION_HEADER.exec(line);

        if (header) {
          const [, caret, name, approvals, owners] = header;
          section = addSection(name.trim());
          // a section is optional only if every header for it is marked optional
          section.optional = section.optional && Boolean(caret);
          section.approvals = approvals ? Number(approvals) : section.approvals;
          section.defaultOwners = tokenize(owners || '').filter(isReference);
          return;
        }

        if (line.startsWith('[') || line.startsWith('^[')) {
          // GitLab reads any line opening with [Name] as a section header, reporting an error
          // when the rest is malformed; without a closing bracket it skips the line
          const close = line.indexOf(']');
          const name = close === -1 ? '' : line.slice(line.indexOf('[') + 1, close).trim();
          if (name) {
            section = addSection(name);
            section.optional = section.optional && line.startsWith('^');
            section.defaultOwners = [];
          }
          return;
        }
      }

      const [rawPattern, ...rest] = tokenize(line);

      let pattern = rawPattern;
      let exclusion = false;

      if (pattern.startsWith('!')) {
        if (!gitlab) {
          // negation is invalid in GitHub CODEOWNERS, which skips the line
          return;
        }
        exclusion = true;
        pattern = pattern.slice(1);
      }

      const segments = gitlab ? compileGitlab(pattern) : compileGithub(pattern);

      if (!segments) {
        return;
      }

      const commentStart = rest.findIndex((token) => token.startsWith('#'));
      const ownerTokens = commentStart === -1 ? rest : rest.slice(0, commentStart);

      /** @type {string[]} */
      let usernames;

      if (exclusion) {
        usernames = [];
      } else if (gitlab) {
        // GitLab has no inline comments: it reads every reference on the line
        usernames = rest.filter(isReference);
        if (!usernames.length) {
          usernames = [...section.defaultOwners];
        }
      } else {
        usernames = ownerTokens;
      }

      /** @type {OwnerEntry & {segments: Array<any>}} */
      const entry = {
        path: rawPattern,
        usernames,
        segments,
        line: index + 1,
        match: (filePath) => pathMatches(segments, normalizeRelative(filePath).split('/')),
      };

      if (commentStart !== -1 && !gitlab) {
        entry.comment = rest.slice(commentStart).join(' ').slice(1).trim();
      }

      if (gitlab) {
        entry.section = section.name;
        entry.exclusion = exclusion;
      }

      // GitLab keys entries by pattern, so a repeated pattern replaces the earlier one
      const key = gitlab ? normalizeGitlab(pattern) : String(index);
      section.entries.delete(key);
      section.entries.set(key, entry);
    });

    this.sections = [...sections.values()].map((s) => ({
      name: s.name,
      optional: s.optional,
      approvals: s.approvals,
      defaultOwners: s.defaultOwners,
    }));

    this.#indexes = [...sections.values()].map((s) => new EntryIndex([...s.entries.values()]));

    /** @type {OwnerEntry[]} */
    this.ownerEntries = [...sections.values()]
      .flatMap((s) => [...s.entries.values()])
      .sort((a, b) => b.line - a.line)
      // eslint-disable-next-line no-unused-vars
      .map(({ segments, ...entry }) => entry);
  }

  /**
   * GitHub: the owners of the last matching entry. GitLab: the owners of the last matching entry
   * in each section, skipping sections with a matching exclusion.
   * @param {string} filePath a path relative to the repository root
   * @returns {string[]}
   */
  getOwner(filePath) {
    const pathSegments = normalizeRelative(filePath).split('/');

    if (this.dialect === 'github') {
      const entry = this.#indexes[0].lastMatch(pathSegments);
      return entry ? [...entry.usernames] : [];
    }

    const owners = new Set();

    for (const index of this.#indexes) {
      const entry = index.lastMatch(pathSegments);

      for (const owner of entry ? entry.usernames : []) {
        owners.add(owner);
      }
    }

    return [...owners];
  }
}

/** @param {any} segment */
function literalSegment(segment) {
  return Array.isArray(segment) && segment.every((token) => typeof token === 'string')
    ? segment.join('')
    : null;
}

/**
 * Narrows the entries a path has to be tested against. Entries are filed by what a matching path
 * must contain:
 * - entries starting with literal segments (`/src/lib/`) go in a tree keyed by those segments,
 *   so only entries along the path's own directories are tried
 * - other entries with a literal segment (`**\/package.json`, `fixtures/`) are keyed by it, so
 *   they are only tried for paths that contain that segment
 * - everything else (`*.md`, `*`) is always tried
 */
class EntryIndex {
  /** @param {Array<OwnerEntry & {segments: Array<any>}>} entries in file order */
  constructor(entries) {
    /** @typedef {{children: Map<string, TreeNode>, entries: Array<OwnerEntry & {segments: Array<any>}>}} TreeNode */
    /** @type {TreeNode} */
    this.root = { children: new Map(), entries: [] };
    /** @type {Map<string, Array<OwnerEntry & {segments: Array<any>}>>} */
    this.bySegment = new Map();
    /** @type {Array<OwnerEntry & {segments: Array<any>}>} */
    this.always = [];

    for (const entry of entries) {
      const { segments } = entry;
      let node = this.root;
      let depth = 0;

      for (; depth < segments.length; depth++) {
        const literal = literalSegment(segments[depth]);
        if (literal === null) {
          break;
        }
        let child = node.children.get(literal);
        if (!child) {
          child = { children: new Map(), entries: [] };
          node.children.set(literal, child);
        }
        node = child;
      }

      // each segment other than ** matches exactly one path segment, so a path can only match
      // if it contains every literal segment of the pattern
      const literal = segments.map(literalSegment).findLast((segment) => segment !== null);

      if (depth > 0) {
        node.entries.push(entry);
      } else if (literal !== undefined && literal !== null) {
        const keyed = this.bySegment.get(literal) || [];
        keyed.push(entry);
        this.bySegment.set(literal, keyed);
      } else {
        this.always.push(entry);
      }
    }
  }

  /**
   * The matching entry with the highest line number, or null when none match or a matching
   * entry is an exclusion.
   * @param {string[]} pathSegments
   */
  lastMatch(pathSegments) {
    /** @type {(OwnerEntry & {segments: Array<any>}) | null} */
    let winner = null;
    let excluded = false;

    const consider = (/** @type {Array<OwnerEntry & {segments: Array<any>}>} */ entries) => {
      for (const entry of entries) {
        if (
          !excluded &&
          (!winner || entry.line > winner.line || entry.exclusion) &&
          pathMatches(entry.segments, pathSegments)
        ) {
          if (entry.exclusion) {
            excluded = true;
          } else {
            winner = entry;
          }
        }
      }
    };

    consider(this.always);

    for (const segment of new Set(pathSegments)) {
      const keyed = this.bySegment.get(segment);
      if (keyed) {
        consider(keyed);
      }
    }

    let node = this.root;
    for (const segment of pathSegments) {
      const child = node.children.get(segment);
      if (!child) {
        break;
      }
      node = child;
      consider(node.entries);
    }

    return excluded ? null : winner;
  }
}

/**
 * Lists a directory's entries, or returns null when it is missing or unreadable.
 * @param {string} directory
 */
function readDirectory(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return null;
  }
}

/**
 * @param {string} start
 * @param {string} fileName
 */
function findCodeowners(start, fileName) {
  let directory = path.resolve(start);

  for (;;) {
    for (const location of LOCATIONS) {
      const locationDirectory = path.join(directory, location);
      const entries = readDirectory(locationDirectory);
      const exact = entries && entries.find((entry) => entry.name === fileName);

      if (exact) {
        if (exact.isDirectory()) {
          throw new Error(
            `Found a ${fileName} but it's a directory: ${path.join(locationDirectory, fileName)}`,
          );
        }

        return { filePath: path.join(locationDirectory, fileName), location };
      }

      const differentCase =
        entries && entries.find((entry) => entry.name.toLowerCase() === fileName.toLowerCase());

      if (differentCase) {
        throw new Error(
          `Found a ${fileName} file but its name is cased differently: ${path.join(
            locationDirectory,
            differentCase.name,
          )}`,
        );
      }
    }

    const parent = path.dirname(directory);

    if (parent === directory) {
      throw new Error(`Could not find a ${fileName} file`);
    }

    directory = parent;
  }
}

class Codeowners {
  /**
   * Searches upwards from `currentPath` for a CODEOWNERS file in each directory's .github/,
   * .gitlab/, .bitbucket/, root, or docs/.
   * @param {string} [currentPath] defaults to process.cwd()
   * @param {string} [fileName]
   * @param {{dialect?: 'github' | 'gitlab'}} [options] the syntax to parse; by default GitLab
   *   for a file in .gitlab/ or one with [Section] headers, otherwise GitHub
   */
  constructor(currentPath, fileName = 'CODEOWNERS', options = {}) {
    const { filePath, location } = findCodeowners(currentPath || process.cwd(), fileName);

    this.codeownersFilePath = filePath;
    this.codeownersDirectory = location
      ? path.dirname(path.dirname(filePath))
      : path.dirname(filePath);

    const contents = fs.readFileSync(filePath, 'utf8');

    let { dialect } = options;

    if (dialect && !DIALECTS.includes(dialect)) {
      throw new Error(`Unknown dialect "${dialect}", expected one of: ${DIALECTS.join(', ')}`);
    }

    if (!dialect) {
      dialect = location === '.gitlab' ? 'gitlab' : detectDialect(contents);
    }

    this.ruleset = new Ruleset(contents, dialect);
    this.dialect = dialect;
    this.ownerEntries = this.ruleset.ownerEntries;
  }

  /**
   * @param {string} filePath relative to codeownersDirectory, or absolute
   * @returns {string[]}
   */
  getOwner(filePath) {
    let relative = filePath;

    if (path.isAbsolute(filePath)) {
      relative = path.relative(this.codeownersDirectory, filePath);

      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return [];
      }
    }

    return this.ruleset.getOwner(relative);
  }

  /**
   * Parses CODEOWNERS contents without touching the filesystem.
   * @param {string} contents
   * @param {{dialect?: 'github' | 'gitlab'}} [options] defaults to GitLab when the contents
   *   have [Section] headers, otherwise GitHub
   */
  static parse(contents, options = {}) {
    const dialect = options.dialect || detectDialect(contents);

    if (!DIALECTS.includes(dialect)) {
      throw new Error(`Unknown dialect "${dialect}", expected one of: ${DIALECTS.join(', ')}`);
    }

    return new Ruleset(contents, dialect);
  }
}

module.exports = Codeowners;
