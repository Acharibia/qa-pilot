# QA Pilot

A Claude Code plugin for QA testers. Give it a URL and a feature, answer a few questions, and Claude tests the feature in Chromium. You get a report an engineer can act on and a Playwright test you can rerun.

> Status: early development (v0.6). Setup, app profiles, logins, feature test runs that can be resumed, reports, and rerunnable Playwright tests work.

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

## Test a feature

Run `/qa-pilot:test-feature`, or just say what to test, for example "test club search on the clubs page". Claude looks around the feature, proposes test cases and waits for your go-ahead. Then it runs each case in Chromium, recording a video, screenshots, console messages, failed requests and a trace of each. The browser is headless by default; ask to watch and it opens a visible window, where you can say "pause" at any time and do a step yourself. It asks before deleting, paying, sending or inviting anything.

If the role can't open the feature's page (a 401 or 403), or the saved login has expired, QA Pilot says so before testing starts, instead of reporting it as a bug. Each finished case is saved as it goes, so a run that stops half way can be picked up again (`qa-pilot run resume`).

Sample files for testing uploads come with the plugin: a PDF, JPEG, PNG and WebP, a text and a CSV file, text named `.png` and an empty `.pdf` (`qa-pilot fixtures` lists them, and `qa-pilot fixtures large --mb 11` makes an oversized one).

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

## Developing the plugin

```bash
npm install
npm test                               # the plugin's own tests
claude plugin validate . --strict      # check the manifests
claude --plugin-dir .                  # try the plugin without installing it
```

`demo-app/` holds Club Fees, a small app with deliberate bugs and an answer key, for measuring how many bugs QA Pilot catches and how many false alarms it raises. See [demo-app/README.md](demo-app/README.md).
