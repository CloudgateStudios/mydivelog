# Redesign Plan — Stamped Logbook

How the stamped look gets from the
[mockups](https://claude.ai/artifact/PtMJy4vRHYBXQS7LYzxJ5R) into the product. Nothing here is
built yet.

The rule the whole plan serves: **many divers have only a site, a date, a depth and a time.**
Every screen has to look finished with those four facts, and with fewer.

## What the code says today

Four things found while planning, and the reason the steps are in this order.

1. **A dive with no start time is stored as midnight.** When the time column is absent or
   blank, the importer says nothing about it. The dive page would then show a 00:00 start.
2. **That can merge two different dives.** The matcher treats two midnights as the same start
   time. Two dives at one site on one day, with depths of 20 m and 20.5 m, score 0.80, which is
   enough to merge without asking, even with durations of 38 and 31 minutes. It needs one of
   them to be in the logbook already when the other is imported.
3. **An edited dive is not safe.** `PATCH /v1/dives/:id` changes the dive but records no
   source. The next import that touches the dive recalculates it from its sources and the edit
   is lost. A dive created through the API has no source at all: a merge would clear fields the
   file lacks, and reverting that import would delete the dive. No screen in the web app calls
   these endpoints yet, but the staff panel's edits have the same weakness.
4. **The log list has no profile to draw.** Samples live in object storage, one file per dive.
   Drawing a curve on each row would mean up to 50 downloads for one page.

Items 1 and 2 were run against the real matcher. Items 3 and 4 come from reading the code.

## Decisions to make

Each has a default, so none of them blocks the first step.

| Decision | Needed by | Default |
|---|---|---|
| When a diver corrects a value their computer recorded, which one shows? | Step 11 | The diver's. The computer's value stays visible beside it. |
| Do the nine hand-drawn site pictures ship? | Step 3 | Public pages only. In a logbook they would be matched by name, and two places can share one. |
| Does the staff panel change too? | Step 2 | No. It keeps its current look, and the design doc says so. |
| Is "Your deepest dive so far" the right headline? | Step 7 | Yes, as a plain fact about the past. Never a target or a prompt to go deeper. |

## The steps

Each step is one pull request unless it says otherwise. Size is relative: S, M or L.

### Part A — Make four-fact dives correct

**1. Record that a start time is unknown** · M

- Add a "start time known" flag to dives, set by every importer.
- With no start time, matching uses the date only and always asks before merging.
- Leave the time out wherever a dive is shown, and carry the flag through export and re-import.
- Order same-day dives by dive number when there is no time to order them by.
- Backfill existing dives from their stored import rows. Do not treat every 00:00 as unknown:
  some night dives do start at midnight.

Done when: a sheet with only the four facts imports, shows no 00:00 anywhere, and the
20 m / 20.5 m pair above asks instead of merging.

Release this one to production by itself, before the look starts to change.

### Part B — Foundations

**2. Colors, type and the page frame** · L

- Replace the Descent tokens, in light **and** dark. The accessibility suite runs every page in
  both, so dark cannot wait. It has not been drawn in this look: mock it up first.
- Swap IBM Plex for Young Serif, Instrument Sans and Barlow Condensed, self-hosted. All three
  are open licensed and packaged the same way as today's fonts. The mockups use four weights;
  ship as few as the design survives.
- Keep columns of numbers in Instrument Sans if Young Serif's figures do not line up.
- New header, phone tab bar and footer. Leave out "Log a dive" until step 12.
- Rewrite [the design system doc](./13-design-system.md) in the same pull request.

**3. The stamp** · M

- The layout rules go in `packages/domain` as pure functions; the drawing is one web component.
- Shape and ink come from the site's name, so renaming a site can change its stamp.
- Test every missing-fact case, long names, accented and non-Latin names, and **feet**. The
  mockups only show meters.
- The worn-ink texture is an SVG filter. Measure a page of 50 before keeping it on list rows.
- Hidden from screen readers wherever the same facts are already in text beside it.

### Part C — Screens

**4. Public pages** · M — landing, formats, how it works, pricing, sign-in, privacy, terms. Lighthouse
checks these on every pull request, so font weight shows up here first.

**5. Small profile curves for lists** · M — store a few dozen points per profile at import, and
backfill the existing ones. Without this, the logbook would draw a flat block for a dive that
has a real curve, and a flat block is meant to say "depth and time only".

**6. Logbook** · L

- Group by trip, then by year for dives in no trip. The mockup groups by place, but most sites
  have no region recorded, so trips are the dependable version.
- Group only when sorted by date. Other sorts show a plain list.
- A group can continue onto the next page of 50, so its count must come from the whole log.
- Saved views and every filter stay. The mockup only shows a "Filters" button.

**7. Dive page** · M

- The derived facts (deepest so far, first time here, nth dive in n days) are pure functions,
  each with a rule for when to say nothing.
- A section appears only when it has something in it.
- Add gas and gear, which the details list leaves out today. Keep the source comparison.

**8. Sites and site page** · M — the stamp shows the deepest depth and the number of dives, not
one dive's facts. The sites list already returns both. Keep the real map, renaming and name suggestions.

**9. Trips** · M — list and trip detail. Detail is not drawn yet. The list needs each trip's
deepest depth and a few of its dives.

**10. Import, review, stats, gear, settings and export** · L, as two pull requests — import and
review first. The real review screen does more than the mockup: grouped decisions, unit choice
and warnings. All of that stays. Settings and export are not drawn yet.

Release Parts B and C to production together, after step 10. Every merge deploys to dev, so dev
will look mixed along the way.

### Part D — Logging by hand

**11. Make edits safe** · L

- Save every edit as a source of its own, so it takes part in merging and survives an import.
- Put a diver's correction above the instrument. This changes a
  [documented merge rule](./05-import-merge-engine.md), so it needs a decision record.
- Creating a dive by hand records a source too.
- Give staff edits the same protection.

Done when: edit a dive, import a file that covers it, revert that import, and the edit is still
there each time.

**12. Log, edit and delete a dive** · L, as two pull requests — log first.

- Four fields, with the rest optional and out of the way.
- Typing a new site name creates a private site. Nothing allows that today.
- Start time is optional, which is why step 1 comes first.
- Delete can be undone. The API already supports restoring a dive.

## Order

Step 1 comes first, then 2 and 3. After that, 4 can run beside 5 to 10. Step 11 depends on none
of the visual work and can start any time after step 1. Step 12 needs 3 and 11.

## Checks on every step

- The existing CI checks, including WCAG 2.2 AA in light and dark on both apps, and Lighthouse
  on the public pages.
- **A second test diver whose logbook has only the four facts.** The demo diver has rich data,
  so without this the sparse screens would go untested. Add it in step 1.
- The browser tests find dives by table markup and `.result-count`. Update them alongside steps
  6 and 10, keeping what they check.
- Keyboard use, the skip link and "Not a dive computer" on every public page stay.

## Not in this plan

Photos, sharing, offline and the mobile apps. They keep their places in the
[roadmap](./11-roadmap.md).
