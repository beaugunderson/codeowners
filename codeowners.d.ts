type Dialect = 'github' | 'gitlab';

interface Options {
  /**
   * The CODEOWNERS syntax to parse. Defaults to GitLab for a file in .gitlab/ or one with
   * [Section] headers, otherwise GitHub.
   */
  dialect?: Dialect;
}

interface OwnerEntry {
  /** The pattern as written in the file */
  readonly path: string;
  /** The owners listed for the pattern (GitLab: or the section's default owners) */
  readonly usernames: string[];
  /** 1-based line number in the file */
  readonly line: number;
  /** Inline comment text after `#` (GitHub) */
  readonly comment?: string;
  /** Section name (GitLab); entries before any header are in "codeowners" */
  readonly section?: string;
  /** Whether this is a `!pattern` exclusion (GitLab) */
  readonly exclusion?: boolean;
  /** Whether a path relative to the repository root matches this pattern */
  match(filePath: string): boolean;
}

interface Section {
  readonly name: string;
  /** `^[Section]`: approval is optional */
  readonly optional: boolean;
  /** `[Section][2]`: approvals required, 0 when unset */
  readonly approvals: number;
  readonly defaultOwners: string[];
}

interface Ruleset {
  readonly dialect: Dialect;
  /** Entries from the last line of the file to the first */
  readonly ownerEntries: OwnerEntry[];
  readonly sections: Section[];
  /**
   * Get the owners of a file or folder. GitHub: the owners of the last matching pattern. GitLab:
   * the owners of the last matching pattern in each section, combined.
   * @param filePath relative to the repository root
   */
  getOwner(filePath: string): string[];
}

interface CodeownersFile extends Ruleset {
  /** The CODEOWNERS file that was found */
  readonly codeownersFilePath: string;
  /** The project root that paths in the CODEOWNERS file are relative to */
  readonly codeownersDirectory: string;
  /**
   * Get the owners of a file or folder.
   * @param filePath relative to codeownersDirectory, or absolute
   */
  getOwner(filePath: string): string[];
}

interface Codeowners {
  /**
   * Searches upwards from cwd for a CODEOWNERS file in each directory's .github/, .gitlab/,
   * .bitbucket/, root, or docs/.
   * @param cwd defaults to process.cwd()
   * @param fileName defaults to CODEOWNERS
   */
  new (cwd?: string, fileName?: string, options?: Options): CodeownersFile;

  /** Parses CODEOWNERS contents without touching the filesystem. */
  parse(contents: string, options?: Options): Ruleset;
}

declare const co: Codeowners;
export = co;
