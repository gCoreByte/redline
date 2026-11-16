---
description: Work through the open redline review comments in this repository
allowed-tools: Bash(redline list:*), Bash(redline resolve:*), Bash(redline reply:*)
---

Run `redline list` to get the open review comments on the uncommitted changes in this repository.

Work through every open comment:

1. Read the comment and the code it points at. Line numbers refer to the current working-tree file; comments marked "(old)" point at removed lines, numbered as in `HEAD`. A comment marked "Outdated" shows the code it was written against, so find where that code went.
2. Make the change the reviewer asked for.
3. Run `redline resolve <id>` once it's handled.
4. If you disagree, the request is unclear, or you need a decision from the reviewer, don't guess. Run `redline reply <id> "<your note>"` and leave the comment open.

When you're done, give a short summary: which comments you resolved, which you replied to, and anything you couldn't do.

$ARGUMENTS
