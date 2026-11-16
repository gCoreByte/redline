# redline

## Hard rule: never leave marks on reviewed repositories

redline must never write anything inside a repository it reviews: no files or folders in the working tree, no edits to `.git/` (`info/exclude`, config, hooks, refs, the index). All state goes under `REDLINE_HOME` (default `~/.redline`), keyed per repository by `store.repoKey()`.

- Run git through `lib/git.js` `git()`, which always passes `--no-optional-locks` so `git status` and `git diff` never refresh the index.
- Temporary files (for example for round diffs) go under `store.storePaths(root).tmp`, never inside the repository.
- `test/features.test.js` ("redline leaves no trace inside the repository") guards this rule. Extend it when you add anything that touches a repository.

## Conventions

- Plain Node 22, CommonJS. The only runtime dependencies are `highlight.js` and `@gitlab/fonts`. The browser loads nothing from the internet, and the CSP allows only `'self'`.
- UI copy addresses the reader with imperatives ("Click Save to keep your changes."), never "X closes."-style narration.
- Commits carry no Claude co-author or "Generated with" lines.
- Run `npm test` before you finish a change.
