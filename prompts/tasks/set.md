This code review covers several git repositories at once:

{{REPOS}}

For each repository, run `redline list -C <path>` to get its open review comments on the uncommitted changes. Work through every open comment in every repository:

1. Read the comment and the code it points at. Line numbers refer to the current working-tree file in that repository; comments marked "(old)" point at removed lines, numbered as in the base version. A comment marked "Outdated" shows the code it was written against, so find where that code went. A comment marked "Reopened" was resolved before: read the latest reply for what the reviewer still wants.
2. Make the change the reviewer asked for. Changes often belong together across repositories (for example an API field and the frontend that reads it), so keep them consistent.
3. Run `redline resolve -C <path> <id>...` once they're handled; it takes several ids at once. To explain what you did as well, run `redline reply -C <path> <id> "<your note>" --resolve`.
4. If you disagree, the request is unclear, or you need a decision from the reviewer, don't guess. Run `redline reply -C <path> <id> "<your note>"` without `--resolve` and leave the comment open. Do this too when the comment leaves a real choice to the reviewer, even if you have a good default.
5. If `redline list -C <path>` shows "Changed since resolved", a later edit touched code under a comment that was already resolved. Check that the fix is still in place, and run `redline reopen -C <path> <id>` and fix it again if it isn't.

Run each `redline` command on its own, not chained with `&&` or `;`.

{{PERMISSIONS}}

When you're done, give a short summary per repository: which comments you resolved, which you replied to, and anything you couldn't do.
