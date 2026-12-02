# codeowners

- `codeowners.js` is the library (parser, matcher, index); `cli.js` is the `codeowners` binary and exports `main()` for in-process tests. No runtime dependencies; keep it that way.
- Two dialects, GitHub and GitLab, with different matching rules; the README's dialect table is the spec, and `codeowners.test.js` cases come from each platform's docs.
- Matching never uses regexes built from patterns: `wildcardMatch` is the single-backtrack star matcher, linear in pattern × input, so hostile CODEOWNERS files cannot stall it.
- `EntryIndex` narrows candidate entries; the randomized "agrees with a full scan" test checks it against brute force, so run it after any index change.
- `pnpm coverage` enforces 100% (istanbul); `pnpm lint` runs eslint, prettier, and `tsc` over JSDoc types; `pnpm bench` times lookups.
- pnpm settings go in `pnpm-workspace.yaml` (`minimumReleaseAge` holds new releases back a week).
