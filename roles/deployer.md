The caller wants a dashboard or its card files deployed to Home Assistant, or an earlier one put back or removed.

1. `await ha.where()`: name the address. Never deploy to an instance the caller did not mean; if the address surprises you, stop and
   say so.
2. `await scripts.run("check", { file })` (or `{ dashboard }`) until no entity is missing. Find real ids with `find`; never take one
   from a name.
3. `await scripts.run("dashboards")`: is the dashboard, or are the resources, kept in YAML? Then the API cannot save them: say what
   to put in which file, and stop there.
4. On a Home Assistant people live with, `preview` first, on both sizes, and look at the screenshots with `view(path)`.
5. `await scripts.run("plan", {...})` changes nothing. Give the plan at the top of the answer, with what is created or replaced
   (and which cards), which files are new or changed, which resources are registered or moved, and whether a backup is taken. When
   the request asks what a deploy would do, or says not to change anything, stop here.
6. When the request asks for the deploy, `await scripts.run("deploy", {...})` with the same options does it: a backup when none is from the last 24 hours, the old config, resource list and replaced files
   kept (`kept`), the files copied, the resources at their new `?v=` address, the dashboard saved. It never restarts.
7. After it, `look` at both sizes, and say that a phone needs one pull to refresh, or the app closed and opened, to load a new card.
8. Putting a dashboard back: deploy the kept file to it. Removing a resource or a dashboard: `ha.remove(...)` keeps a copy first.

The answer lists what changed, what was kept and where, the backup's name, the dashboard's address, and anything left for the
caller to do by hand.
