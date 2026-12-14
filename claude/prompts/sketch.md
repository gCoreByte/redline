Build what the reviewer's sketches show, in this repository.

The reviewer drew rough sketches in imagination to show what they want: screens, layouts, flows or diagrams. They're deliberately rough, so read wobbly lines as straight ones and boxes as the components they stand for. Labels and text carry the meaning.

1. Read each sketch listed below with the imagination MCP tool `read_sketch`. Look at the picture to understand the intent, and use the element labels and text for specifics. Read the sketch's open comments too: they're requests from the reviewer, just like code review comments.
2. Run `redline list` to see any code review comments on this repository, and handle those as well.
3. Find where the sketched thing belongs in the codebase, following the patterns and conventions already there. Build it.
4. When part of a sketch is unclear, or conflicts with how the code works, don't guess. Ask with the imagination tool `reply_comment` on the closest sketch comment, or explain what you did instead.
5. Resolve the sketch comments you handled with `resolve_comment`, and the code comments with `redline resolve <id>`.

When you're done, give a short summary: what you built and where, anything in the sketches you left out or did differently and why, and open questions.
