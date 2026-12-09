---
description: Rerun the Playwright tests QA Pilot saved for a feature, or for every feature, without exploring again — to check a bug fix, catch regressions after a deploy, or confirm tests still pass. Explains what changed since the feature was tested, and repairs tests whose locators the app's redesign broke, without ever weakening what they check. Use when the tester asks to rerun, retest, regression-test or verify a fix.
argument-hint: "[feature]"
---

# Rerun saved tests

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

1. `qa-pilot profile show` to confirm the app. If the tester named a feature, use its folder name under `qa/tests/`. With no feature named, rerun everything.
2. If a feature's tests create records (`createsData` in `qa/tests/<feature>/qa-pilot.json`, or names built with `Date.now()`), tell the tester what a rerun creates, especially records the app can't delete, and go ahead unless they object. With `--repeat`, multiply it.
3. `qa-pilot rerun [feature …]`. Add `--headed` if the tester wants to watch, and `--env <name>` for another environment. To look at one test closely, `qa-pilot rerun <feature> --test <name> --trace`. If a saved login has expired, refresh it with `/qa-pilot:login` and run again.
4. For each feature, read `tests[]` in the JSON. `before` is what the scenario did in the QA run the test came from. Tell the tester:
   - **passed**: still works.
   - **failing**, when `before` was `passed`: something changed. Work out whether it's the app or the test (see below).
   - **known-bug**: the bug found earlier is still there (the test failed at its `// bug:` line).
   - **known-bug-elsewhere**: a bug's test failed, but not at its `// bug:` line (`failedAt` says where), so it says nothing about the bug. Usually a step before it changed: treat it like a failing test (below). `bugCheck` explains.
   - **known-bug-now-passes**: the bug looks fixed. Offer to confirm it and, if the tester agrees, remove the `test.fail(…)` line and run `qa-pilot rerun <feature> --repeat 3`. Report "fix verified" when all three attempts pass.
   - **flaky**: the outcome changed between attempts. Say so; don't call it a bug or a pass.

   Point them to Playwright's report for failures, with screenshots, video and trace: `npx playwright show-report <runDirectory>/playwright-report`, run from `qa/`.

## Comparing environments

To see whether a build behaves the same somewhere else (before moving a release from staging to UAT, say), run `qa-pilot rerun <feature> --compare-env <other>`. Each feature then has a `comparison` listing only the tests whose outcome differs between the two, with both outcomes. Both environments need saved logins for the role. A difference is either the build (one has a fix the other lacks) or the environment (data, settings, a service down). Say which, if you can tell.

## Before a release

`qa-pilot release` puts every feature's latest full rerun on one page (`qa/release/summary-<time>.html`, with a `.md` to paste) and gives a verdict:
- **not ready:** saved tests fail, or a blocker from a QA run is still open;
- **not checked:** some features weren't rerun recently;
- **ready with known issues;**
- **ready.**

Rerun the features first (`qa-pilot rerun`), then make the summary and give the tester the verdict, the reason, and the path. Offer to open it.

## When a test fails

Find out why before changing anything:
1. Read the `error`, then open the trace for the failing test from Playwright's report.
2. To see the app as it is now, open a QA run on the test's start page (`qa-pilot run start --feature "<feature>" --start <startPath from qa/tests/<feature>/qa-pilot.json>`). Walk the steps with `playwright-cli` as in `/qa-pilot:test-feature`, then `qa-pilot run stop`.
3. Decide:
   - **The test is out of date and the behaviour is the same**, for example a renamed button, a moved element or a new wrapper. Fix the locator using the code `playwright-cli` prints, then rerun with `--repeat 3`. This needs no approval.
   - **The behaviour changed.** If it's clear the change was intended (the tester or a ticket says so), update the test's steps and the plan in `qa/specs/<feature>.plan.md` together, after telling the tester what changed. If it's not clear whether it was intended or is a regression, **stop and ask the tester**. Show the scenario, the expect that no longer holds, and what the app does now.
   - **The app is broken** (a regression): leave the test as it is. Report it as a bug with the rerun's evidence, and offer to run `/qa-pilot:test-feature` on the feature for a full write-up.

Never weaken a test to make it pass. Don't remove or loosen an expect, swap a text check for a visibility check, widen a pattern, add `test.fail`, skip it, or add fixed waits. Changing what a test checks always needs the tester's agreement.
