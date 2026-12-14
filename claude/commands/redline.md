---
description: Work through the open redline review comments in this repository
allowed-tools: Bash(redline list:*), Bash(redline resolve:*), Bash(redline reopen:*), Bash(redline reply:*), mcp__imagination__read_sketch, mcp__imagination__compare_versions, mcp__imagination__reply_comment
---

Run `redline list` to get the open review comments on the uncommitted changes in this repository. `redline list --ids` prints a one-line summary per comment when you only need to see what's still open.

If `redline list` mentions sketches, read each one with the imagination MCP tool `read_sketch` first. A sketch shows what the reviewer imagined: match its layout and wording unless a comment says otherwise, and treat its open comments as requests too. When you can't or shouldn't follow part of a sketch, say why with the imagination tool `reply_comment` on the relevant sketch comment, or in a `redline reply`.

Work through every open comment:

1. Read the comment and the code it points at. Line numbers refer to the current working-tree file; comments marked "(old)" point at removed lines, numbered as in `HEAD`. A comment marked "Outdated" shows the code it was written against, so find where that code went. A comment marked "Reopened" was resolved before: read the latest reply for what the reviewer still wants.
2. Make the change the reviewer asked for.
3. Run `redline resolve <id>...` once they're handled; it takes several ids at once. To explain what you did as well, run `redline reply <id> "<your note>" --resolve`.
4. If you disagree, the request is unclear, or you need a decision from the reviewer, don't guess. Run `redline reply <id> "<your note>"` without `--resolve` and leave the comment open. Do this too when the comment leaves a real choice to the reviewer, even if you have a good default.
5. If `redline list` shows "Changed since resolved", a later edit touched code under a comment that was already resolved. Check that the fix is still in place, and run `redline reopen <id>` and fix it again if it isn't.

Comments of kind `note` explain the code and ask for no change. Skip them unless a reply asks for something.

After a large rewrite, run `redline list` again before you finish, so you catch fixes the rewrite undid.

When you're done, give a short summary: which comments you resolved, which you replied to, and anything you couldn't do.

$ARGUMENTS
