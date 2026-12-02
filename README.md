# QA Pilot

A Claude Code plugin for QA testers. Give it a URL and a feature, answer a few questions, and Claude tests the feature in Chromium. You get a report an engineer can act on and a Playwright test you can rerun.

> Status: early development (v0.1). Setup works; the testing commands are being built.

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

Then run `/qa-pilot:login` for each kind of user. A Chromium window opens on the login page; log in as you normally would (SSO and MFA work), then close the window. QA Pilot saves the session and checks it works. Claude never sees your password, and the saved session stays on your computer, readable only by your user account.

| Command | What it does |
|---|---|
| `/qa-pilot:setup` | Install Playwright and Chromium, or check they are installed |
| `/qa-pilot:profile` | Create, show or change the app profile |
| `/qa-pilot:login` | Save or refresh a login, or check which logins still work |

## Developing the plugin

```bash
npm install
claude plugin validate . --strict      # check the manifests
claude --plugin-dir .                  # try the plugin without installing it
```
