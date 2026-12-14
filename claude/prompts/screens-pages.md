---
description: Suggest which pages to screenshot for the changes under review
---

Find the pages in this app whose look the changes under review affect, and suggest them to the reviewer so redline can screenshot them. Don't edit any files.

1. Run `redline diff` to see the changes.
2. Run `redline shots` to see the app URL, the pages already listed and the suggestions already made. Don't suggest those again.
3. Run `redline logins` to see the saved logins for this repository. Pick the one a page needs: an admin-only page needs an admin login, a customer page a customer login. Leave the login out for public pages.
4. Work out which URLs render the changed code: follow changed views, templates, components, styles, translations and serializers back to their routes (for example `config/routes.rb`, a router file or the pages folder). Use real paths with real ids where a route needs one; look them up in seeds, fixtures or the code if you have to.
5. Suggest each page with its own command, and say in the reason what changed on it:

       redline shots suggest /organizations/1/settings --name "Organization settings" --login admin-local --reason "New tabs layout in settings/_tabs.html.erb"

Suggest only pages where the change is visible, at most eight, most important first. Run each `redline` command on its own, not chained with `&&` or `;`.

When you're done, reply with a short list of what you suggested and any changed screens you couldn't map to a URL.

$ARGUMENTS
