---
description: Suggest which pages to screenshot for the changes under review
---

Find the pages in this app whose look the changes under review affect, and suggest them to the reviewer so redline can screenshot them. Don't edit any files.

1. Run `redline diff` to see the changes.
2. Run `redline shots` to see the app URL, the pages already listed and the suggestions already made. Don't suggest those again. If no app URL is set, give each page as a full URL on the app's local host, for example `http://localhost:3000/organizations/1/settings`, so adding the page sets the app URL too.
3. Run `redline logins` to see the saved logins for this repository. Pick the one a page needs: an admin-only page needs an admin login, a customer page a customer login. Leave the login out for public pages.
4. Work out which URLs render the changed code: follow changed views, templates, components, styles, translations and serializers back to their routes (for example `config/routes.rb`, a router file or the pages folder). Use real paths with real ids where a route needs one; look them up in seeds, fixtures or the code if you have to.
5. Suggest each page with its own command, and say in the reason what changed on it:

       redline shots suggest /organizations/1/settings --name "Organization settings" --login admin-local --reason "New tabs layout in settings/_tabs.html.erb"

6. When the change is only visible after a click, such as a modal, a tab, a dropdown or an expanded row, add the steps that open it with `--step`, one per step, and use `--only` to capture just the modal or element:

       redline shots suggest /projects --name "New project modal" --login admin-local --step "click text:New project" --step "wait .modal" --only ".modal" --reason "New visibility field in projects/_form"

   A step is `click <selector>`, `type <selector> = <text>`, `press Enter|Escape|Tab|ArrowDown|ArrowUp|Space`, `hover <selector>`, `wait <selector>` or `wait <ms>`. A selector is CSS or `text:<visible text>`. Prefer opening a modal from the page it belongs to over its own URL, because a modal's own URL often renders without the page around it. Try the steps first with `redline shots url <full url> --login <id> --step ... --only ...` and read the image it prints, so you only suggest steps that work.

, at most eight, most important first. Run each `redline` command on its own, not chained with `&&` or `;`.

When you're done, reply with a short list of what you suggested and any changed screens you couldn't map to a URL.

$ARGUMENTS
