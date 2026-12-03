---
description: Test what a code change touched — a branch, uncommitted work or a GitHub pull request. Reads the change, works out which pages, permissions, rules and flows it affects, then tests those plus the nearest regressions and reruns the saved tests that cover them. Use when the tester asks to test a PR, a branch, a fix, "what changed" or "this ticket's changes".
argument-hint: "[pull request number or branch]"
---

# Test a change

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

1. **Find the code.** The profile's `source.repo` says where the app's code is (`qa-pilot profile show`). If it's not set, ask the tester for the folder, and offer to add it to `qa-pilot.yml`.
2. **Read the change.**
   - A pull request: `qa-pilot changes --pr <number>` (needs the `gh` command, logged in).
   - The current branch, including uncommitted work: `qa-pilot changes`, with `--base <branch>` if it didn't start from the default branch.

   It lists the changed files by kind (routes, permissions, validation, screens, server, data, config, styles, tests), with advice for each, the URLs the change seems to add or alter (`routeHints`), and the saved tests whose pages it touches (`relatedSavedTests`). Then read the diff itself (`readDiff` gives the command) and the files around it, enough to understand what each change is meant to do. The change's own tests and the PR description say what the author intended.
3. **Decide where it runs.** The change has to be deployed somewhere QA Pilot can open: the tester's local copy on that branch, or a preview or staging URL. If the environment isn't in the profile, add it (never a production host). Confirm with the tester which build it is.
4. **Plan.** Follow `/qa-pilot:test-feature` from step 1, with a plan built from the change:
   - **What changed**, from every angle the kinds call for. A permissions change means trying each action as a role that may and one that may not. A validation change means boundaries and the exact new messages. A screen change means every control on it, empty and error states, and long text.
   - **The nearest regressions:** the flows that use the changed code without being its point, such as other screens using a changed component or rule. Give them priority P1 or P2.
   - Name the PR or branch, and its commit, in the plan's overview, and link each scenario to the change it checks (`**Covers:** PR #123: new appeal fee`).
   - Put anything in the diff you can't test from the browser (a queue job, an email's wording, a migration on old data) under "not covered", with the reason.
5. **Rerun the related saved tests** after the run: `qa-pilot rerun <feature …>` for each of `relatedSavedTests`, and any others the tester names. Report a saved test that broke as a regression the change caused, unless the change meant to alter that behaviour; then say which, and ask before updating the test.
6. **Report** as `/qa-pilot:test-feature` does. In chat, open with a verdict on the change: ready, ready with minor issues, or not ready. Give the reason in a line, then the details.

Reading the code tells you what the change is *meant* to do. Expects still come from what the app *should* do (the ticket, the criteria, good practice). Where the code and the expected behaviour disagree, that's a finding.
