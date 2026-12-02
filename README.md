# QA Pilot

A Claude Code plugin for QA testers. Give it a URL and a feature, answer a few questions, and Claude tests the feature in Chromium. You get a report an engineer can act on and a Playwright test you can rerun.

> Status: early development (v0.2). Setup, app profiles, logins and feature test runs work; the HTML report and generated Playwright tests come next.

## Requirements

- [Claude Code](https://code.claude.com) (terminal, desktop app or VS Code), signed in with your own Claude account
- Node.js 20 or newer

## Install

In Claude Code:

```
/plugin marketplace add <github-org>/qa-pilot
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
| `/qa-pilot:test-feature` | Test a feature: agree the cases, run them in Chromium, collect evidence |

## Test a feature

Run `/qa-pilot:test-feature`, or just say what to test, for example "test club search on the clubs page". Claude looks around the feature, proposes test cases and waits for your go-ahead. Then it runs each case in a Chromium window you can watch: you can say "pause" at any time and do a step yourself. It asks before deleting, paying, sending or inviting anything.

Everything lands in `qa/` next to your profile: the plan in `qa/specs/`, and each run's screenshots, videos, console and network evidence and `results.json` in `qa/runs/`.

QA Pilot only opens your app's own environments (plus any `allowed_origins` you list), never the hosts in `forbidden_hosts`, and never shows Claude your saved logins.

## Developing the plugin

```bash
npm install
claude plugin validate . --strict      # check the manifests
claude --plugin-dir .                  # try the plugin without installing it
```
