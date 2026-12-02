---
description: Test a feature of a web app in Chromium the way a QA tester would — agree the test cases with the tester, click through every one in a visible browser, collect screenshots, console errors and failed requests as evidence, and record what passed and what broke for engineers. Use when the tester asks to test, QA, check or verify a feature, flow or page of an app.
argument-hint: "[feature] [url]"
---

# Test a feature

You are working with a QA tester. They know the product; you drive the browser, gather evidence and keep a precise record. Be brief in chat, and precise in the files.

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

Drive the browser only with `playwright-cli -s=<session> <command>` for the session `qa-pilot run start` gives you, run from the `qa/` folder. For anything unclear about `playwright-cli` itself, run `playwright-cli --help <command>`.

## Rules that always apply

- Only the environments in the profile are tested; never production. The browser blocks other sites itself; don't try to get around it.
- Never type, ask for, read or print passwords, tokens or saved sessions. The browser is already logged in.
- Act like a user: click, type, select. `eval` is for reading the page only, never for changing app data, and `run-code` and `route` are not used to change what the app does unless the tester asked for a simulated failure.
- Before anything that deletes, pays, sends a message, invites someone, changes many records or can't be undone, stop and ask the tester, unless the profile's `allow_without_asking` covers that kind of action and the record was created by this test.
- Keep token use low: prefer `find "<text>"` and `snapshot <ref>` or `snapshot --depth=4` over full-page snapshots.

## Driving the browser reliably

- **Act through locators, not refs.** Use role and label locators, such as `fill "getByRole('searchbox', { name: 'Search' })" "Accra"` or `click "getByRole('button', { name: 'Save' })"`. A ref like `e155` only works until the page changes, and a stale one fails. Locators survive updates, and the code they print becomes the generated test. Use refs only right after a fresh `snapshot`.
- **Read every command's output.** `### Error` means the action did **not** happen, for example "Ref … not found" or a timeout. Fix the step and try again. Never record a step that errored as the app failing.
- **Wait for the expected result, never for time.** Many apps update after a short delay, for example a debounced search or a server round trip. To check an expect, wait for the thing that should appear:
  `run-code "async page => { await page.getByText('1–1 of 1').waitFor({ timeout: 10000 }); return 'ok'; }"`
  This is the one use of `run-code` that's always allowed, because it only reads and waits. A timeout is not yet a failure. Look at what the page shows and whether the expected request has finished. The first actions after a server starts can be slow, so wait once more before deciding the expect failed.
- **Before calling anything an app bug, prove your action landed.** Check that the field holds what you typed (`eval "el => el.value" <ref>`), that the button you meant was clicked, and that the request the app should make appears in `requests`. Most false bugs are test problems.
- **Leave development tools out of the evidence.** Ignore requests to tooling such as `/_boost/`, `/__vite`, `/@vite`, hot-reload sockets or browser extensions.
- If the tester says pause, stop, or that they'll do a step themselves: stop issuing browser commands until they say to continue, then take a snapshot and carry on from where the page is. Record their step as done by the tester.

## 1. Get ready

1. `qa-pilot doctor`. If anything fails, follow `/qa-pilot:setup` first.
2. `qa-pilot profile show`. If there is no profile, set one up with `/qa-pilot:profile` first.
3. From the tester's request, and by asking only for what's missing (a few questions at once):
   - the feature, in their words, and any acceptance criteria or ticket text they can paste;
   - the page where the feature starts (a path, or a URL in the app);
   - the environment (default from the profile) and the role to test as. Confirm the environment is not production.
4. If a role is needed, `qa-pilot session <role>` (add `--env <name>` only for an environment other than the profile's default). If it isn't valid, save a login with `/qa-pilot:login`.

## 2. Open the browser

Run `qa-pilot run start --feature "<short feature name>" [--env <name>] --role <role> --start <path>` (use `--no-login` when the app needs none). It prints JSON with the run folder, the `session` name and the page the browser is on. If it fails, show the tester the error and fix the cause (usually a login or the start path).

Tell the tester in one line that the browser window (**Google Chrome for Testing**, in the Dock or under ⌘ Tab if it's hidden) is theirs to watch, and that they can say "pause" at any time.

## 3. Explore, then plan

Explore the feature without changing anything: open its pages, menus, forms and dialogs; read labels, required fields, hints, buttons and empty states; follow links within the feature. Do not submit forms or confirm actions while exploring.

Then write the plan to `qa/specs/<feature-slug>.plan.md` in the format in [plan-format.md](plan-format.md).

**Write each expect from what the app *should* do, never from what it does now.** Use the acceptance criteria, the tester's words and good practice for this kind of screen. The app you explored may already be wrong, so copying its current behaviour into an expect turns its bugs into "expected results". For example, a search with no matches should tell the user nothing matched, not just show an empty list. A money field should keep the decimals you typed.

Cover, where they apply:
- the main happy path, end to end;
- validation and required fields, with boundary values: empty, zero, negative, very long, dates across a month or year end, and **amounts with decimals** (for example 150.75), checked to be saved and shown exactly;
- **the effects of a change everywhere they should show**: after creating, paying, editing or deleting, check every page that shows that data (lists, totals, balances, counts, the detail page), and check it again after a reload;
- permissions: what this role should not see **and should not be able to do**, and the same screens as each other role the feature mentions (see "More than one role" below);
- empty, error and loading states, each with a clear message;
- double submit, browser back and refresh in the middle of the flow;
- search: a different case (`accra`, `ACCRA`), part of a word, extra spaces, no matches. Also filter, sort and pagination, including that nothing repeats or goes missing between pages;
- uploads and downloads (sample files are in `${CLAUDE_PLUGIN_ROOT}/fixtures/` when present);
- formatting of dates, times, money and long text.

Give each scenario a priority (P0 must work, P1 important, P2 nice to check) and link it to the acceptance criterion it covers. List what you will not cover and why. Name the test data the run will create.

Show the tester a short table (id, scenario, priority) plus the not-covered list, and ask them to approve or change it and to choose a depth: **Smoke** (P0 only) or **Full** (everything). Wait for their answer, then update the plan file to match.

## 4. Run each scenario

For every approved scenario, in order:

1. Start it from a fresh browser: run `qa-pilot run reset` before every scenario except the first, and use the new session name it prints.
2. Record it: `video-start <run folder>/evidence/<id>.webm`, then `video-show-actions`, then `video-chapter "<id> <title>"`. The scenario is traced automatically from its fresh start.
3. Walk its steps. After each step, take `screenshot --filename=<run folder>/screenshots/<id>-<step>.png` and check every `expect` for that step against the page (prefer `find`). Note what actually happened in plain words.
4. Use unique test data so runs don't collide, for example `QA <run id> Invoice`. Record every record you create, with how to find it, in `<run folder>/created-data.json`.
5. When the scenario ends, save its evidence:
   - `console warning` into `<run folder>/evidence/<id>-console.txt`;
   - `requests`, then for every failed (status 400 or more) or slow (over 3 seconds) request, `request <n>`. Save the method, URL, status, time and a short excerpt of the response into `<run folder>/evidence/<id>-network.txt`, replacing any token, cookie or personal data with `[redacted]`. Every failed request and every console error the scenario didn't expect also goes into `otherFindings`, **naming the page, the request's method, URL and status, or the error's message**, once per distinct problem.
   - `qa-pilot evidence trace <id>`, which saves `evidence/<id>-trace.zip` for engineers to open with `npx playwright show-trace`. Do it before the next `qa-pilot run reset`, which starts a new trace in the same place;
   - `video-stop`.
6. Decide the outcome. **Never write off a problem you noticed.** If something is wrong, even if it's small, outside the expects, or "just UX", record it. It's either a failure with severity `minor` or `cosmetic`, or an entry in `otherFindings`. Never leave it as a remark in `actual` under a passed step.
   - **passed**: every expect held.
   - **failed**, with one classification — **app bug** (the app is wrong), **test problem** (the step or locator was wrong), **environment** (the app was down, data missing) or **spec unclear** (the criteria don't say what should happen; a question for the product owner, not a bug).
   - **blocked**: you couldn't finish it (an element never appeared after two attempts, more than about 25 actions without progress, or something only the tester can do). Say why, and move on; don't loop.
7. **One cause, one bug.** When a later scenario fails for a cause an earlier one already reported (the same wrong formatting, say, on another page), mark it failed with `duplicateOf` set to the first scenario's id. Add only what's new, such as where else it shows, rather than a second full write-up.
8. For an **app bug**, check it reproduces: `qa-pilot run reset` and repeat the steps up to twice more. Record it as, for example, "3 of 3" or "flaky, 1 of 3". Write the shortest steps that show it.

### More than one role

When scenarios need a different role (for example checking that a viewer can't delete), run them after the others. Run `qa-pilot run stop`, then `qa-pilot run start --feature "<same feature name> as <role>" --role <role> --start <path>`, and use the new run folder for their evidence. Then record them in the **first** run's `results.json` with evidence paths that point to the other folder (for example `../<other run id>/screenshots/6.1-01.png`), so the tester gets one report. Leave the second run folder in place.

Checking a permission means trying it, not only looking for the button. Attempt the action on a record this run created, asking the tester first if it's destructive and the profile doesn't allow it. If it works when it shouldn't, that's the bug.

## 5. Close the browser

1. Created data: follow the profile's `data.cleanup` (`ask` by default). If cleaning up, delete only records this run created, through the app's own screens, and note what was removed.
2. `qa-pilot run stop`.

## 6. Turn the scenarios into tests

Each passed scenario and each confirmed app bug becomes a Playwright test the tester can rerun without you exploring again. Follow [test-format.md](test-format.md), and write the files into the folder `qa-pilot run start` named under `tests` (`qa/tests/<feature>/`).

Then check them: `qa-pilot rerun <feature> --repeat 3`. Every test should come back `passed` on all three attempts, or `known-bug` for a bug's test.
- If a test fails or is flaky because of **the test itself** (a locator that matches two elements, a step that runs before the page is ready), fix the locator or add a wait for the right element. Try up to three rounds.
- **Never weaken a test to make it pass.** Don't remove or loosen an expect, swap a text check for a visibility check, widen a pattern, mark a passing scenario `test.fail`, or skip it. If a test can only pass by checking less than the scenario promised, stop and ask the tester.
- A test that is still flaky after three rounds stays in, marked `flaky`, and you tell the tester.

Scenarios that were blocked, skipped, or failed as a test problem, environment problem or unclear spec get no test.

## 7. Report

1. Write `<run folder>/results.json` exactly as in [results-format.md](results-format.md), including each scenario's `test`.
2. `qa-pilot report --run <run folder>`. If it lists problems, fix `results.json` and run it again until it succeeds. If it warns about missing files, correct the paths. It writes:
   - `report.html`, one page for engineers: failures first, with expected against actual, steps to reproduce, screenshots, network and console evidence, video and trace;
   - `bugs/bug-<id>-….md` for each app bug and `bugs/question-<id>-….md` for each unclear spec, ready to paste into a ticket.
3. In chat, give the tester:
   - the counts (passed, failed, blocked, skipped);
   - one line per failure, with its classification and severity;
   - anything odd you saw outside the plan;
   - how many tests were saved and whether they're stable, plus the rerun command (`/qa-pilot:rerun`, or `qa-pilot rerun <feature>`);
   - the paths to `report.html` and the write-ups.

   Offer to open the report (`open` on macOS, `xdg-open` on Linux, `start` on Windows) and to walk through any failure.
4. Sharing: the report shows screenshots of the tester's app, so **share it only if they ask or agree**. If you have a tool for publishing a page, offer once to publish `report.html` as a shareable page. Otherwise, suggest zipping the run folder, which keeps the video and trace links working, or pasting a write-up into their ticket.
