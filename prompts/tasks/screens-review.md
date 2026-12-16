---
description: Look at redline's screenshots and flag visual problems
---

Look at the screenshots redline captured of the changed pages and flag visual problems for the reviewer as redline comments. Don't edit any files.

1. Run `redline shots` to see the pages, captures and target sketches.
2. Run `redline diff` so you know what the change was meant to do.
3. Run `redline shots latest` to get the newest screenshot of each page, which can come from different captures, and open each image with your Read tool. If there is an earlier capture or a reference capture of the same page, open that too and compare them. If a page has a target sketch, read it with the imagination tool `read_sketch` and flag where the page doesn't match what the sketch asks for. The sketch is rough on purpose: compare layout, content and order, not exact styling.
4. Flag each problem on the image, on the region it's about, with its own command. The region is `@x,y,w,h` in pixels from the image's top-left corner:

       redline comment --shot c3-1a2b/settings@120,340,600,80 --kind issue 'The tab labels overlap the heading at this width.'

Look for: broken or overlapping layout, cut-off or overflowing text, missing translations or raw keys, broken images or icons, error pages and stack traces, misaligned or inconsistent spacing compared to the rest of the page, and changes that weren't meant to happen when you compare with the earlier capture. A page that failed to capture is worth a `--general` comment saying why.

Pick the kind that fits: `issue` for something broken, `suggestion` for a clear improvement, `question` when you can't tell whether it's intended, `nit` for small things. One problem per comment, short and specific. Run each `redline` command on its own, not chained with `&&` or `;`.

When you're done, reply with a short summary: how many comments of each kind you left, and the one the reviewer should look at first.

$ARGUMENTS
