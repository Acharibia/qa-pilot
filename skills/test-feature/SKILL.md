---
description: Test a feature of a web app in Chromium the way a QA tester would — agree the test cases with the tester, click through every one in the browser, collect screenshots, console errors and failed requests as evidence, and record what passed and what broke for engineers. Use when the tester asks to test, QA, check or verify a feature, flow or page of an app.
argument-hint: "[feature] [url]"
---

# Test a feature

You are working with a QA tester. They know the product; you drive the browser, gather evidence and keep a precise record. Be brief in chat, and precise in the files.

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

QA Pilot commands work from the app's folder (where `qa-pilot.yml` is) or any folder inside it, such as `qa/`. Drive the browser only with `playwright-cli -s=<session> <command>` for the session `qa-pilot run start` gives you, run from the `qa/` folder. For anything unclear about `playwright-cli` itself, run `playwright-cli --help <command>`.

## Rules that always apply

- Only the environments in the profile are tested; never production. The browser blocks other sites itself; don't try to get around it.
- Never type, ask for, read or print passwords, tokens or saved sessions. The browser is already logged in.
- Act like a user: click, type, select. `eval` is for reading the page only, never for changing app data, and `run-code` and `route` are not used to change what the app does. Moving the clock and simulating network trouble (`qa-pilot clock`, `qa-pilot network`) are only for scenarios the tester approved in the plan.
- Before anything that deletes, pays, sends a message, invites someone, changes many records or can't be undone, stop and ask the tester, unless the profile's `allow_without_asking` covers that kind of action and the record was created by this test. A step the tester approved in the plan counts as asked, for records this run created.
- Keep token use low: prefer `find "<text>"` and `snapshot <ref>` or `snapshot --depth=4` over full-page snapshots.

## Driving the browser reliably

- **Act through locators, not refs.** Use role and label locators, such as `fill "getByRole('searchbox', { name: 'Search' })" "Accra"` or `click "getByRole('button', { name: 'Save' })"`. A ref like `e155` only works until the page changes, and a stale one fails. Locators survive updates, and the code they print becomes the generated test. Use refs only right after a fresh `snapshot`. When a name matches two elements, add `exact: true` or scope it (`getByRole('dialog').getByRole(…)`).
- **Read every command's output.** `### Error` means the action did **not** happen, for example "Ref … not found", "not a valid target" or a timeout. Fix the step and try again. Never record a step that errored as the app failing.
- **Wait for the expected result, never for time.** Many apps update after a short delay, for example a debounced search or a server round trip. To check an expect, wait for the thing that should appear:
  `run-code "async page => { await page.getByText('1–1 of 1').waitFor({ timeout: 10000 }); return 'ok'; }"`
  This is the one use of `run-code` that's always allowed, because it only reads and waits. A timeout is not yet a failure. Look at what the page shows and whether the expected request has finished. The first actions after a server starts can be slow, so wait once more before deciding the expect failed.
- **Before calling anything an app bug, prove your action landed.** Check that the field holds what you typed (`eval "el => el.value" <ref>`), that the button you meant was clicked, and that the request the app should make appears in `requests`. Most false bugs are test problems.
- **Leave development tools out of the evidence.** `qa-pilot evidence finish` already leaves out tooling such as `/_boost/`, Vite and Debugbar, and the browser hides development overlays such as Herd's badge. If another overlay covers the app's buttons, ask the tester to add it to `hide_selectors` in the profile.
- If the tester says pause, stop, or that they'll do a step themselves: stop issuing browser commands until they say to continue, then take a snapshot and carry on from where the page is. Record their step as done by the tester.

### Lists, dialogs and things that cover others

- **While a dropdown, menu or popover is open, the rest of the page can vanish from the snapshot** (it is marked hidden while the list has focus). A locator for a field outside it then "does not match any elements". Choose an option, or click somewhere neutral, before acting on anything else. Don't read that as the form having gone.
- **Escape can close the whole dialog**, not just the open list. Close a list by choosing an option instead, and check the dialog is still open before the next step.
- **When a click times out with "… intercepts pointer events", find out whether a user could click it.** That message means another element sits over the target. Check what is on top:
  `run-code "async page => { const box = await page.getByRole('option', { name: 'Hudson' }).boundingBox(); return page.evaluate(({ x, y }) => { const top = document.elementFromPoint(x, y); return { top: top?.outerHTML.slice(0, 120), bodyPointerEvents: getComputedStyle(document.body).pointerEvents }; }, { x: box.x + 20, y: box.y + box.height / 2 }); }"`
  Then click there with the real mouse: `mousemove <x> <y>`, `mousedown`, `mouseup`, and check the result. If a real click doesn't work either, it's an **app bug**: users can't click it (for example a list rendered outside a modal dialog that blocks pointer events). If it's a development overlay, hide it (see above). Try the keyboard too (arrow keys and Enter), and record whether that works, because it's the workaround.
- **401 or 403 on a page of the feature** means the role may not open it. Don't test around it: stop and tell the tester. It's an **environment** problem (a missing permission or role, data not set up) unless the role clearly should be refused.

### Time, two people at once, and network trouble

- **Deadlines and expiry**, such as "an appeal within 7 days" or "an invite expires after 48 hours". Move time instead of waiting: `qa-pilot clock set 2027-01-31T23:59`, then `qa-pilot clock forward 2m` to cross midnight, or `forward 8d` to pass a deadline. Add `--frozen` to stop time where you set it.
  - This moves the **browser's** clock only. It affects what the page's own scripts work out (date pickers, countdowns, "today"), not what the server checks.
  - For a rule the server enforces, add `--server`. That runs the profile's `server_clock` commands, and only works if the app offers a way to fake its time on test environments. Ask the tester before using it, and put it back with `qa-pilot clock reset --server` when the scenario ends.
  - If the app has no such way, test what you can (the page's handling, the dates shown and sent), and list the rule under "not covered", saying why.
- **Two people at once**: two editors on one record, an approval racing a change, a delete while someone else is saving. `qa-pilot run add-browser [--role <role>]` opens a second browser on the same run, as another role or the same one. Drive each with its own `-s=<session>`. Do the steps in the order that makes the clash: both open the record, the first saves, then the second saves.
  - Expect the app to stop the second save or tell its user the record changed, never to lose the first save without a word.
  - The next `qa-pilot run reset` closes the extra browser.
- **Network trouble**, to check the app copes:
  - `qa-pilot network offline` in the middle of a save, then `online`;
  - `qa-pilot network fail "**/api/cases*" --status 500` for one failing request;
  - `qa-pilot network slow` for a slow connection, or `slow "<pattern>" --ms 5000` for one slow request, which is useful for double-submit checks.

  Expect a clear message, what was typed kept, nothing saved twice, and a working retry. `qa-pilot network reset` undoes it, and so does the next `run reset`.

### Downloads, translations, speed and privacy

- **Check what a download contains, not just that it arrived.** After a click that downloads, the output's `### Events` says `Downloaded file <name> to "<path>"`. Run `qa-pilot inspect "<path>"`. It gives a PDF's text page by page, a CSV's columns and rows, a picture's size, or an Office file's text, and lists anything that looks wrong: an empty file, a PDF with no text, a name that doesn't match the contents, uneven CSV rows, "undefined", "NaN" or a placeholder left in. Compare the contents with the screen: the same amounts, names, dates and totals, and the right state (a void stamp on a cancelled invoice, for example). Anything different is a bug.
- **Translations:** `qa-pilot text pseudo` makes every text about 40% longer and accented, between ⟦ and ⟧. `qa-pilot text rtl` lays the page out right to left. Screenshot the feature's screens, and look for text that is cut off, overlapping or spilling out of its box, and for text without ⟦ ⟧ (it never goes through translation). Locators by name stop matching while it's on, so `qa-pilot run reset` afterwards. Include it when the app is or will be translated.
- **Speed:** every page load is measured. `qa-pilot evidence finish` lists `slowPages` (slow first byte, slow largest paint, or layout shift). Before the report, run `qa-pilot speed`, which saves `speed.json` (shown in the report) and compares with the feature's last run. Put each slow page and each page slower than last time in `otherFindings` with kind `performance`. Local development servers are slower than real ones, so on a local environment report only big outliers.
- **Privacy:** if the profile has `privacy.hide_personal_data: true`, email addresses and phone numbers are covered in screenshots and videos, and the profile's private elements are blurred. You still read the page as it is. If the tester plans to share reports and the app shows real people's data, suggest turning it on.

### Uploads

- Sample files: `qa-pilot fixtures` lists them with full paths: a PDF, JPEG, PNG and WebP, a .txt and .csv, text named .png and an empty .pdf. `qa-pilot fixtures large --mb 11` makes an oversized file for checking size limits.
- To choose a file, click the upload area so the file chooser opens (`### Modal state … File chooser`), then `upload <full path>`.
- If an upload fails, find out where. `request-body <n>` doesn't show a file's contents, so an empty-looking file part is not proof the file was missing. Run `qa-pilot evidence upload-check --path <the upload address> --file <file> --field <field name>`, adding `--extra '{"<name>":"<value>"}'` for any other fields the page's request sent. It posts the file from the logged-in page with and without those fields and says whether the server or the page is at fault. Tell the tester first, since it uploads a temporary file.

## 1. Get ready

1. `qa-pilot doctor`. If anything fails, follow `/qa-pilot:setup` first.
2. `qa-pilot profile show`. If there is no profile, set one up with `/qa-pilot:profile` first.
3. From the tester's request, and by asking only for what's missing (a few questions at once):
   - the feature, in their words, and any acceptance criteria or ticket text they can paste;
   - the page where the feature starts (a path, or a URL in the app);
   - the environment (default from the profile) and the role to test as. Confirm the environment is not production;
   - **who should not be able to use it.** If the profile has only one role, or none that should be refused, offer to add one and save its login now (`/qa-pilot:login`), so permissions can be tried, not just assumed. If they'd rather not, list it under "not covered".
4. If a role is needed, `qa-pilot session <role>` (add `--env <name>` only for an environment other than the profile's default). If it isn't valid, save a login with `/qa-pilot:login`.
5. To test a branch, pull request or fix rather than a whole feature, use `/qa-pilot:test-change`, which plans from the code change.
6. If an earlier run of this feature was interrupted (`qa-pilot results status` shows scenarios left), offer to carry on with it (see "Resuming a run" below) instead of starting again.

## 2. Open the browser

Run `qa-pilot run start --feature "<short feature name>" [--env <name>] --role <role> --start <path>` (use `--no-login` when the app needs none). It prints JSON with the run folder, the `session` name and the page the browser is on.

- The browser is **headless** by default; everything is recorded, so the tester sees it all in the report. Add `--headed` only if the tester asks to watch. A visible browser can run out of memory on a heavy app and close within seconds; if it does, start again without `--headed`.
- If it fails because **the login has expired**, save a fresh one with `/qa-pilot:login` and run the command again.
- If it fails because **the start page answered 401 or 403**, the role can't open it. Tell the tester. It's an environment problem (often a permission that was never given to the role, or a seeder or migration not run), not a test result. Don't go on until it's fixed or another role is chosen.
- Read any `warnings` (a 404 start path, a server error) and settle them with the tester before exploring.

Tell the tester in one line that the run has started and that they can say "pause" at any time.

## 3. Explore, then plan

Explore the feature without changing anything: open its pages, menus, forms and dialogs; read labels, required fields, hints, buttons and empty states; follow links within the feature. Do not submit forms or confirm actions while exploring.

**If the tester would rather show the flow than describe it**, run `qa-pilot record --feature "<name>" [--role <role>] --start <path>` (Bash timeout 1,500,000 ms). The recorder opens logged in; they click through the flow once and close the window, and the steps are saved as Playwright code in `qa/recordings/`. Read the recording as the happy path, in their own order and data, then add the edge cases, validation and permission scenarios around it. The recorder window isn't limited to the app, so tell them to stay in it.

**If the profile has `source.repo` (the app's code), read it while planning.** It tells you what the app intends, and catches what exploring misses:
- **routes** for the feature's URLs and every action they accept, including ones no button shows;
- **authorization** (policies, guards, middleware, permission checks) for who may see and do each thing. That becomes the permission scenarios, and explains a 403;
- **validation rules and their messages** for the boundaries to try and the exact text to expect;
- **the screens' components** for every control, state and message, including error and empty states you couldn't reach;
- **anything shared** (a component, rule or widget other screens use), for `alsoAffects` if it breaks.

Read only; never change the app's code. List the files you relied on under the plan's overview (`**Sources:** …`). Expects still come from what the app *should* do: code that contradicts the criteria or good practice is a finding, not the expected result.

Then write the plan to `qa/specs/<feature-slug>.plan.md` in the format in [plan-format.md](plan-format.md).

**Write each expect from what the app *should* do, never from what it does now.** Use the acceptance criteria, the tester's words and good practice for this kind of screen. The app you explored may already be wrong, so copying its current behaviour into an expect turns its bugs into "expected results". For example, a search with no matches should tell the user nothing matched, not just show an empty list. A money field should keep the decimals you typed.

Cover, where they apply:
- the main happy path, end to end;
- validation and required fields, with boundary values: empty, zero, negative, very long, dates across a month or year end, and **amounts with decimals** (for example 150.75), checked to be saved and shown exactly;
- **the effects of a change everywhere they should show**: after creating, paying, editing or deleting, check every page that shows that data (lists, totals, balances, counts, the detail page), and check it again after a reload;
- permissions: what this role should not see **and should not be able to do**, and the same screens as each other role the feature mentions (see "More than one role" below);
- empty, error and loading states, each with a clear message, **including the form after a refused save**: the fields and what was typed stay, and each problem is named;
- double submit, browser back and refresh in the middle of the flow;
- choosing from every kind of list on the screen **with the mouse**, not only the keyboard;
- **time rules** (deadlines, expiry, "after N days", month and year ends) by moving the clock;
- **two people at once** on the same record, when people share records;
- **network trouble** during a save: offline, a failing request, a slow one;
- search: a different case (`accra`, `ACCRA`), part of a word, extra spaces, no matches. Also filter, sort and pagination, including that nothing repeats or goes missing between pages;
- uploads and downloads (see "Uploads" above): each accepted type, a refused type, a file named with the wrong extension, an empty file and one over the size limit;
- **what each download contains**, compared with the screen (see "Downloads, translations, speed and privacy" above);
- longer translated text and right-to-left layout, when the app is or will be translated;
- formatting of dates, times, money and long text (including one long unbroken word).

Give each scenario a priority (P0 must work, P1 important, P2 nice to check) and link it to the acceptance criterion it covers. List what you will not cover and why. Name the test data the run will create, and **say which records the app can't delete**, because every rerun of the saved tests creates them again.

Show the tester a short table (id, scenario, priority) plus the not-covered list, and ask them to approve or change it and to choose a depth: **Smoke** (P0 only) or **Full** (everything). Wait for their answer, then update the plan file to match.

Then save what was asked in `<run folder>/notes.json` (see [results-format.md](results-format.md)): the description, the acceptance criteria and the depth.

## 4. Run each scenario

For every approved scenario, in order:

1. Start it from a fresh browser: run `qa-pilot run reset` before every scenario except the first, and use the new session name it prints. If the reset fails because the login expired, save a fresh one with `/qa-pilot:login` and reset again.
2. `qa-pilot evidence start <id> --title "<scenario name>"`. This records the video, with actions shown. The scenario is also traced from its fresh start.
3. Walk its steps. After each step, take `screenshot --filename=<run folder>/screenshots/<id>-<step>.png` and check every `expect` for that step against the page (prefer `find`). Note what actually happened in plain words.
4. Use unique test data so runs don't collide, for example `QA <run id> Invoice`. Note every record you create, with how to find it, for `createdData`.
5. When the scenario ends, `qa-pilot evidence finish <id>`. It saves the console messages, the failed and slow requests (with development tooling left out and secrets redacted), the trace and the video, and prints the console errors and failed requests as entries ready for the results. Every failed request and console error the scenario didn't expect also goes into `otherFindings`, **naming the page, the request's method, URL and status, or the error's message**, once per distinct problem.
6. Decide the outcome. **Never write off a problem you noticed.** If something is wrong, even if it's small, outside the expects, or "just UX", record it. It's either a failure with severity `minor` or `cosmetic`, or an entry in `otherFindings`. Never leave it as a remark in `actual` under a passed step.
   - **passed**: every expect held.
   - **failed**, with one classification — **app bug** (the app is wrong), **test problem** (the step or locator was wrong), **environment** (the app was down, a permission or data missing) or **spec unclear** (the criteria don't say what should happen; a question for the product owner, not a bug).
   - **blocked**: you couldn't finish it (an element never appeared after two attempts, more than about 25 actions without progress, or something only the tester can do). Say why, and move on; don't loop.
   - **When the plan guessed how the app would enforce a rule and it does it another way that still meets the criterion**, the scenario passes. For example, the plan expected a "too long" message but the field simply stops at the limit. Record what the app does in `actual`, and update the plan's expect to the stronger, accurate check (here: the field holds exactly the limit). That is not weakening: the criterion is still checked. If the other way doesn't meet the criterion, it's a failure.
7. **One cause, one bug.** When a later scenario fails for a cause an earlier one already reported (the same wrong formatting, say, on another page), mark it failed with `duplicateOf` set to the first scenario's id. Add only what's new, such as where else it shows, rather than a second full write-up.
8. **Say what else a bug may break.** When the cause is in something shared (a component, a list or upload widget, a layout, a rule used elsewhere), put where else it probably shows in `failure.alsoAffects`, such as "every dialog that uses the same searchable list". Keep it a short, honest guess.
9. For an **app bug**, check it reproduces: `qa-pilot run reset` and repeat the steps up to twice more. Record it as, for example, "3 of 3" or "flaky, 1 of 3". Write the shortest steps that show it.
   - **Look for an existing ticket.** If the profile has `tracker.github`, run `qa-pilot similar-bugs "<bug summary>"`. If the tester has a Jira, Linear or other tracker connector, search it the same way, by the bug's distinctive words. Put real matches in `failure.relatedTickets` and tell the tester. A match on the same bug means adding this evidence to that ticket instead of filing a new one; a closed match may mean the bug came back.
10. **Save the scenario now**: write `<run folder>/scenarios/<id>.json` with its full record (see [results-format.md](results-format.md)). If the run is interrupted, every saved scenario is kept.
11. For an **app bug**, make a clip for the ticket once the scenario file is saved: `qa-pilot clip <id>` writes `evidence/<id>-clip.gif`. It shows a title card, then each step's screenshot with what was done and seen, with the failing step in red. The report and the write-up link to it.

### More than one role

When scenarios need a different role (for example checking that a viewer can't delete), run them after the others. Run `qa-pilot run stop`, then `qa-pilot run start --feature "<same feature name> as <role>" --role <role> --start <path>`, and use the new run folder for their evidence. Then save their scenario files in the **first** run's `scenarios/` folder, with evidence paths that point to the other folder (for example `../<other run id>/screenshots/6.1-01.png`), so the tester gets one report. Leave the second run folder in place.

Checking a permission means trying it, not only looking for the button. Attempt the action on a record this run created, asking the tester first if it's destructive and the profile doesn't allow it. If it works when it shouldn't, that's the bug.

### Resuming a run

If the browser closed or the session ended part way, `qa-pilot run resume` reopens the run (or `qa-pilot run resume <run id>` for an older one). It prints `progress`: which scenarios are saved and which are left. Carry on with the first one left, in the same run folder.

## 5. Close the browser

1. Created data: follow the profile's `data.cleanup` (`ask` by default). If cleaning up, delete only records this run created, through the app's own screens, and note what was removed.
2. `qa-pilot run stop`.

## 6. Turn the scenarios into tests

Each passed scenario and each confirmed app bug becomes a Playwright test the tester can rerun without you exploring again. Follow [test-format.md](test-format.md), and write the files into the folder `qa-pilot run start` named under `tests` (`qa/tests/<feature>/`). In each bug's test, mark the assertion that shows the bug with `// bug: <what it shows>`.

While writing one test, check it on its own: `qa-pilot rerun <feature> --test <test name> --trace`. This works during a run too.

If the tests create records, add `"createsData": "<what each rerun creates, and whether the app can delete it>"` to `qa/tests/<feature>/qa-pilot.json`, so reruns can warn the tester. Before repeating them, tell the tester how many records the check will create.

Then check them all: `qa-pilot rerun <feature> --repeat 3`. Every test should come back `passed` on all three attempts, or `known-bug` for a bug's test.
- **known-bug-elsewhere** means a bug's test failed somewhere other than its `// bug:` line, usually because an earlier step is wrong or the check ran too early. Fix the test until it fails at the marked line. A bug's test must fail *because of the bug*.
- **known-bug-now-passes** straight after the run means the bug's test doesn't catch the bug. Common causes: it checked before the save's response arrived (wait for the response first), or a loose pattern matched something else on the page (use the app's exact message). Fix it; never remove the check.
- If a test fails or is flaky because of **the test itself** (a locator that matches two elements, a step that runs before the page is ready), fix the locator or add a wait for the right element. Try up to three rounds.
- **Never weaken a test to make it pass.** Don't remove or loosen an expect, swap a text check for a visibility check, widen a pattern, mark a passing scenario `test.fail`, or skip it. If a test can only pass by checking less than the scenario promised, stop and ask the tester.
- A test that is still flaky after three rounds stays in, marked `flaky`, and you tell the tester.

Scenarios that were blocked, skipped, or failed as a test problem, environment problem or unclear spec get no test. Update each scenario file's `test` with the outcome.

## 7. Report

1. Finish `<run folder>/notes.json` with `otherFindings`, `notCovered` and `createdData`.
2. `qa-pilot report --run <run folder>`. It builds `results.json` from `scenarios/` and `notes.json`, checks it and writes the report. If it lists problems, fix the scenario files or notes and run it again until it succeeds. If it warns about missing files, correct the paths. It writes:
   - `report.html`, one page for engineers: failures first, with expected against actual, steps to reproduce, screenshots, network and console evidence, what else may be affected, video and trace;
   - `bugs/bug-<id>-….md` for each app bug and `bugs/question-<id>-….md` for each unclear spec, ready to paste into a ticket.
3. In chat, give the tester:
   - the counts (passed, failed, blocked, skipped);
   - one line per failure, with its classification and severity, and what else it may affect;
   - anything odd you saw outside the plan, and any environment problem to fix;
   - how many tests were saved and whether they're stable, plus the rerun command (`/qa-pilot:rerun`, or `qa-pilot rerun <feature>`), and the records each rerun creates;
   - the paths to `report.html` and the write-ups.

   Offer to open the report (`open` on macOS, `xdg-open` on Linux, `start` on Windows) and to walk through any failure.
4. Sharing: the report shows screenshots of the tester's app, so **share it only if they ask or agree**. To send it with its videos and traces, `qa-pilot report --run <run folder> --zip` makes `<run>.zip`. If you have a tool for publishing a page, offer once to publish `report.html` as a shareable page; say that its screenshots come along but the video and trace links won't work there. Otherwise suggest pasting a write-up into their ticket.
5. Old runs: if `qa/runs/` has abandoned runs (`qa-pilot clean` lists them), offer to remove them with `qa-pilot clean --yes`.
