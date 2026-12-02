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

## Developing the plugin

```bash
npm install
claude plugin validate . --strict      # check the manifests
claude --plugin-dir .                  # try the plugin without installing it
```
