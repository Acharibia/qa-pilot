# Club Fees: measuring QA Pilot

Club Fees is a small invoices app with a sign-in page, a searchable list split into pages, forms to create invoices and record payments, and deleting. It runs clean, or with 12 deliberate bugs listed in `answer-key.json`. Running QA Pilot against the buggy version shows how many real bugs it finds and how many false alarms it raises. `tests/demo-app.test.mjs` proves each bug appears only in the buggy version.

## Measure a change to the plugin

1. Start both versions (each in its own terminal):

   ```bash
   node demo-app/server.mjs --bugs --port 4311   # buggy
   node demo-app/server.mjs --port 4310          # clean
   ```

2. Make an empty folder **outside this repository**, so the run can't see the answer key, and copy the profile into it:

   ```bash
   mkdir -p ~/qa-eval && cp demo-app/qa-pilot.yml ~/qa-eval/
   ```

3. In that folder, start Claude Code with the plugin (`claude --plugin-dir <path to qa-pilot>`). Save both logins with `/qa-pilot:login`: owner@demo.test / owner-pass and viewer@demo.test / viewer-pass. Then ask, for example:

   > Test invoices on the buggy environment: the list, searching and paging, creating an invoice, recording payments and deleting. Acceptance criteria: amounts must be more than zero; due dates can't be before issue dates; payments can't exceed what is owed; money shows as GHS 1,234.50; only owners can change invoices. Full depth.

   Approve the plan as Claude proposes it, so every run is comparable.

4. Score the run:

   ```bash
   node demo-app/score.mjs ~/qa-eval/qa/runs/<run>
   ```

   It prints the bugs caught, the bugs missed and any false alarms (failures reported as app bugs that match no deliberate bug). Check false alarms by hand. A real finding the answer key doesn't describe is worth adding to it.

5. Check the saved tests against both versions: `qa-pilot rerun` on the `buggy` environment should report the bugs' tests as `known-bug`, and with `--env clean` as `known-bug-now-passes` and everything else `passed`.

Add each score to [scores.md](scores.md), so a change that makes QA Pilot miss more bugs or raise more false alarms shows up.

## The bugs

See `answer-key.json`. In short: overpayments accepted, negative amounts accepted, case-sensitive search, a repeated row across pages, decimals dropped, due dates before issue dates accepted, money without separators or two decimals, a stale balance in the list, no empty-search message, a console error with a failing request, viewers able to delete, and a nonsense range for a page past the end.
