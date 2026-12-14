---
description: Review the changes in this repository and flag problems as redline comments
allowed-tools: Bash(redline list:*), Bash(redline diff:*), Bash(redline comment:*)
---

Review the code changes in this repository like a careful senior reviewer, and leave what you find as redline comments for the reviewer. Don't edit any files.

1. Run `redline diff` to see the changes under review. It prints exactly what the redline page shows: uncommitted changes, everything on a branch, or a single commit.
2. Run `redline list --json --all` to see the comments already left, including ones you flagged in an earlier review. Don't repeat them.
3. Read the code around the changes where you need context, and the repository's CLAUDE.md or contributing guide if there is one.
4. Flag each problem with its own `redline comment`:
   - `redline comment app/models/user.rb:42 --kind issue 'Text'` for one line, `user.rb:42-48` for a range.
   - Add `--old` to point at removed lines, numbered as in the base version.
   - Leave out the line for a comment on the whole file, or use `--general` for one that spans files.
   - Line numbers are the new-file numbers on the `+` side of the diff.
   - Anchor each comment on the line with the code or text it is about, never on a blank line. redline rejects comments on blank lines.

Pick the kind that fits:

- `issue`: a bug, security hole, data loss, a broken contract or a missing migration. Say what goes wrong and when.
- `suggestion`: a clearly better approach, a missing test, or code that breaks the repository's conventions.
- `question`: something you can't judge without knowing what the author meant.
- `nit`: small style or naming points. Use these sparingly.

Focus on what the change does. Mention problems in untouched code only when the change makes them worse. Keep each comment short and specific, with one problem per comment: name the problem, why it matters and what to do instead. Don't praise the code or describe what it does. Fewer, well-founded comments beat many weak ones, and if nothing is worth flagging, leave no comments. When you aren't sure, ask a `question` instead of claiming an `issue`.

When the fix is small and certain, add a suggestion block. It replaces exactly the commented lines, so keep the indentation:

    redline comment app/models/user.rb:42 --kind suggestion <<'EOF'
    Use `find_by!` so a missing user raises instead of returning nil.
    ```suggestion
        user = User.find_by!(email: email)
    ```
    EOF

Use that heredoc form whenever the text has backticks, quotes or several lines. Run each `redline` command on its own, not chained with `&&` or `;`.

When you're done, reply with a short summary: how many comments of each kind you left, and the one the reviewer should look at first.

$ARGUMENTS
