This code review covers several git repositories at once:

{{REPOS}}

For each repository, run `redline list -C <path>` to get its open review comments on the uncommitted changes. Work through every open comment in every repository:

1. Read the comment and the code it points at. Line numbers refer to the current working-tree file in that repository; comments marked "(old)" point at removed lines, numbered as in the base version. A comment marked "Outdated" shows the code it was written against, so find where that code went.
2. Make the change the reviewer asked for. Changes often belong together across repositories (for example an API field and the frontend that reads it), so keep them consistent.
3. Run `redline resolve -C <path> <id>` once it's handled.
4. If you disagree, the request is unclear, or you need a decision from the reviewer, don't guess. Run `redline reply -C <path> <id> "<your note>"` and leave the comment open.

Run each `redline` command on its own, not chained with `&&` or `;`.

The reviewer has to approve, in redline, anything beyond the `redline` commands and edits inside these repositories, and may be slow to answer or say no. So don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools. Ask only when you need it, for example to read a file in a repository that isn't part of this review.

When you're done, give a short summary per repository: which comments you resolved, which you replied to, and anything you couldn't do.
