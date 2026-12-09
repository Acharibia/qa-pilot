# QA Pilot

A Claude Code plugin for QA testers. Give it a URL and a feature, answer a few questions, and Claude tests the feature in Chromium. You get a report an engineer can act on and a Playwright test you can rerun.

> **Works in Claude Code only** (terminal, desktop app or VS Code). It drives a browser on your own computer, so it can't run in Claude on the web or in Cowork.

> Status: early development (v0.7). Setup, app profiles, logins, feature test runs that can be resumed, reports, and rerunnable Playwright tests work.

## Requirements

- [Claude Code](https://code.claude.com) (terminal, desktop app or VS Code), signed in with your own Claude account
- Node.js 20 or newer

## Install

In Claude Code:

```
/plugin marketplace add Acharibia/qa-pilot
/plugin install qa-pilot@qa-pilot
```

Then run `/qa-pilot:setup` once. It installs the bundled Playwright packages and downloads Chromium.

## Set up an app

Start Claude Code in a folder for the app you test (one folder per app works well) and run `/qa-pilot:profile`. Claude asks for the app's environments, the production address to stay away from, and the kinds of user you test as, then saves the answers in `qa-pilot.yml`. Share that file with your team so nobody answers the questions twice.

Then run `/qa-pilot:login` for each kind of user. A Chromium window opens on the login page; log in as you normally would (SSO and MFA work). The window closes by itself once you're in (or close it yourself), and QA Pilot saves the session and checks it works. Claude never sees your password, and the saved session stays on your computer, readable only by your user account.

| Command | What it does |
|---|---|
| `/qa-pilot:setup` | Install Playwright and Chromium, or check they are installed |
| `/qa-pilot:profile` | Create, show or change the app profile |
| `/qa-pilot:login` | Save or refresh a login, or check which logins still work |
| `/qa-pilot:test-feature` | Test a feature: agree the cases, run them in Chromium, collect evidence, save them as tests |
| `/qa-pilot:rerun` | Rerun saved tests to check a fix or catch regressions, without exploring again |
| `/qa-pilot:test-change` | Test what a branch or pull request changed, and rerun the saved tests it touches |

## Test a feature

Run `/qa-pilot:test-feature`, or just say what to test, for example "test club search on the clubs page". Claude looks around the feature, proposes test cases and waits for your go-ahead. Then it runs each case in Chromium, recording a video, screenshots, console messages, failed requests and a trace of each. The browser is headless by default; ask to watch and it opens a visible window, where you can say "pause" at any time and do a step yourself. It asks before deleting, paying, sending or inviting anything.

If you have the app's code, add its folder to `qa-pilot.yml` (`source.repo`). Claude then reads the routes, permission rules, validation messages and screens while planning, which finds the actions no button shows and the exact messages to expect. With the code, `/qa-pilot:test-change` tests a branch or pull request (`qa-pilot changes --pr 123` lists what it touched), and reruns the saved tests for the pages it changed. Everything is read-only.

Some bugs only show over time, with two people, or on a bad connection, and QA Pilot can test for each:
- **Time:** `qa-pilot clock` moves the browser's clock, to test deadlines and expiry without waiting. If your app has a way to fake its own time on test environments, `server_clock` in `qa-pilot.yml` moves that too.
- **Two people:** `qa-pilot run add-browser` opens a second logged-in browser, for two people editing the same record.
- **Network trouble:** `qa-pilot network` simulates going offline, a failing request or a slow connection, to check the app copes.

Saved tests can do the same: there's an `asRole` fixture for a second user.

Other checks come built in:
- **Downloads:** QA Pilot checks what a download contains, not just that it arrived. `qa-pilot inspect` reads PDFs, CSVs, pictures and Office files, and flags empty files, missing text and placeholders left in. Saved tests use `readDownload` for the same check.
- **Translations:** `qa-pilot text pseudo` stretches and accents every text, so cut-off or untranslated text shows up, and `text rtl` lays the page out right to left.
- **Speed:** every page load is timed, and `qa-pilot speed` lists slow pages and pages slower than the feature's last run. The report shows them.
- **Privacy:** set `privacy.hide_personal_data` in `qa-pilot.yml` to cover email addresses, phone numbers and chosen elements in screenshots and videos.

For the people who pick up the bugs:
- **Clips:** `qa-pilot clip <scenario>` makes an animated GIF of a bug's steps with captions, ready for a ticket or a chat.
- **Existing tickets:** `qa-pilot similar-bugs` looks in your GitHub issues for a ticket that may already describe the bug (add `tracker.github` to `qa-pilot.yml`). Jira and Linear are searched through your connectors.
- **Two environments:** `qa-pilot rerun <feature> --compare-env uat` runs the saved tests on two environments and shows only where they differ.
- **Before a release:** `qa-pilot release` gathers every feature's latest rerun into one page: what's broken, which known bugs remain, which look fixed, what was never tested, and a verdict.

Rather show a flow than describe it? `qa-pilot record` opens Playwright's recorder, logged in. You click through once, and Claude builds the plan from your recording, adding the edge cases.

If the role can't open the feature's page (a 401 or 403), or the saved login has expired, QA Pilot says so before testing starts, instead of reporting it as a bug. Each finished case is saved as it goes, so a run that stops half way can be picked up again (`qa-pilot run resume`).

Sample files for testing uploads are made on your computer the first time they're needed: a PDF, JPEG, PNG and WebP, a text and a CSV file, text named `.png` and an empty `.pdf` (`qa-pilot fixtures` lists them, and `qa-pilot fixtures large --mb 11` makes an oversized one).

Everything lands in `qa/` next to your profile: the plan in `qa/specs/`, and each run in `qa/runs/<run>/`:

- `report.html`: one page for engineers. Failures come first, with what was expected and what happened, steps to reproduce, screenshots, failed requests, console errors, what else the bug may affect, video and trace. Each has a "Copy bug report" button.
- `bugs/`: a ready-to-paste write-up for each bug, and a question for each place the acceptance criteria don't say what should happen.
- `screenshots/` and `evidence/`: the raw screenshots, videos, console and network logs, and traces. Open a trace with `npx playwright show-trace evidence/<scenario>-trace.zip`.

## Rerun without exploring

Every scenario that passed, and every bug that was found, is saved as a Playwright test in `qa/tests/<feature>/`. Each test is checked three times before it's kept, and it never checks less than the scenario did. A bug's test passes while the bug is there and tells you when it's fixed.

Run `/qa-pilot:rerun` (or `qa-pilot rerun <feature>`) after a fix or a deploy. You'll hear what still passes, what broke, which known bugs remain and which look fixed, with Playwright's own report for any failure. A bug's test is only counted as "still there" when it fails at the line that checks the bug. If the app's screens changed and only the test is out of date, Claude repairs the test. If the behaviour changed, it asks you first. `qa-pilot rerun <feature> --test <name> --trace` runs a single test with a full trace.

Tests that create records create them again on every rerun. QA Pilot tells you which, especially records the app can't delete.

To share a report, `qa-pilot report --zip` packs the run folder so the video and trace links keep working. The report shows screenshots of your app, so share it only where that's fine. `qa-pilot clean` lists abandoned and old run folders, and `--yes` removes them.

Things that cover the app in the browser, such as a chat widget, can be hidden with `hide_selectors` in `qa-pilot.yml`; development overlays such as Herd's badge are hidden already. Requests that aren't the app's own can be left out of the evidence with `ignore_requests`.

QA Pilot only opens your app's own environments (plus any `allowed_origins` you list), never the hosts in `forbidden_hosts`, and never shows Claude your saved logins.

## What QA Pilot runs, downloads and stores

Everything QA Pilot does happens on your computer, through Claude Code. It has no server of its own, collects no analytics and sends nothing to its author.

**What it downloads**, once, during `/qa-pilot:setup` (`qa-pilot doctor --fix`) or when Claude Code installs the plugin:
- the Node packages listed in `package.json` and pinned in `package-lock.json` (`@playwright/test`, `@playwright/cli`, `yaml`, `ajv`, Mozilla's `pdfjs-dist` for reading PDFs, and `gifenc` for bug clips), with `npm install` from the npm registry;
- Chromium for Playwright (about 300 MB), with `playwright install chromium` from Playwright's download servers, into Playwright's usual browser folder (for example `~/Library/Caches/ms-playwright` on macOS).

**What it connects to** while testing: only the app you test, at the environment URLs in your `qa-pilot.yml`, plus any `allowed_origins` you list there (such as a sign-in provider). The test browser blocks every other site for page navigation, and never opens the hosts in `forbidden_hosts`. Like any page, the app itself may load scripts or images from elsewhere.

**What it runs** on your computer: Node scripts in `bin/` and `scripts/`, Playwright, its recorder and `playwright-cli` (the bundled packages), the system `zip` and `unzip` commands (for traces, shared reports and reading Office files), `git` and `gh` to read a change in the app's code and to search GitHub issues for similar bugs (read-only, only for `qa-pilot changes` and `qa-pilot similar-bugs`) on macOS, `osascript` to bring the test browser's window to the front, and the `server_clock` commands you put in `qa-pilot.yml` (only with `qa-pilot clock … --server`, which Claude asks you about first). Everything is readable source; nothing is compiled or minified.

**What it stores:**
- Saved logins (browser cookies and storage for each role you log in as), sample upload files and the like, in the plugin's data folder (`~/.claude/plugins/data/…`, or `~/.qa-pilot`). Session files are readable only by your user account. Claude Code removes the plugin's data folder when you uninstall the plugin; the `~/.qa-pilot` fallback, used only outside Claude Code, stays until you delete it.
- Test plans, tests and run results, including screenshots, videos and traces of the app you tested, in a `qa/` folder next to your `qa-pilot.yml`. They stay there until you delete them (`qa-pilot clean` helps).

Screenshots and videos show whatever your app shows, which may include personal data. They leave your computer only if you share them.

**The guard hook.** QA Pilot adds a `PreToolUse` hook (`hooks/hooks.json`, running `scripts/guard.mjs`) that checks Claude's Bash, Read, Edit and Write calls. It refuses:
- reading or changing saved login files;
- `playwright-cli` commands that would expose a session (`state-save`, `state-load`, `cookie-list`, `cookie-get`);
- `playwright-cli` navigation to a site outside the app being tested or on its never-test list.

It lets everything else through, never changes your permission settings, and fails open if anything goes wrong.

## Developing the plugin

```bash
npm install
npm test                               # the plugin's own tests
claude plugin validate . --strict      # check the manifests
claude --plugin-dir .                  # try the plugin without installing it
```

`demo-app/` holds Club Fees, a small app with deliberate bugs and an answer key, for measuring how many bugs QA Pilot catches and how many false alarms it raises. See [demo-app/README.md](demo-app/README.md).
