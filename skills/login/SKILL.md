---
description: Save or refresh a login for one of the app's roles — the tester logs in by hand in a visible Chromium window (SSO and MFA work) and QA Pilot keeps the session for later tests. Also checks whether saved logins still work. Use when the tester wants to log in, a test needs a role that has no saved login, or a saved login has expired.
---

# Save a login

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

The tester types their own password into the browser. You never see it, never ask for it, and never read, print or copy a saved session file.

1. Make sure there is a valid profile with roles (`qa-pilot profile validate`). If not, set one up with `/qa-pilot:profile` first.
2. Work out the role and environment: the one the tester named, otherwise the profile's defaults. To use the default environment, leave `--env` out entirely; `--env` only takes a name listed under `environments` in the profile. If they want every role, do them one at a time.
3. Check whether a working login already exists: `qa-pilot session <role> [--env <name>]`. If it says logged in, tell them and ask whether to replace it anyway.
4. Tell the tester in a line or two that a browser window called **Google Chrome for Testing** will open on the login page, and they should log in as that role. They have 9 minutes. If they can't see it, it's in the Dock or under ⌘ Tab.
   - If the role has a `check.url` in the profile, the window **closes by itself** once they're in.
   - Otherwise they close the window themselves when they're done.
5. Run `qa-pilot login <role> [--env <name>] --timeout 9 --json` with a Bash timeout of 600000 ms. It returns when the login is detected or the window is closed.
6. Read the JSON:
   - `saved: true` and `check.status: "valid"` — confirm it worked and where it landed.
   - the check is not valid: the login probably didn't finish (`endedBy: "timeout"` means time ran out), or the profile's check page or login path is wrong. With `keptPrevious: true`, the earlier login is untouched. Show the reason, and offer to try again or to fix the role's `check` in the profile and rerun `qa-pilot session`.
   - `saved: false` — show the error and offer to try again.

To check logins without changing them: `qa-pilot session --all [--env <name>]`, and offer a fresh login for each one that is missing or expired.

Saved sessions are tied to one app, environment and role. They live in the plugin's data folder, readable only by the tester's own user account, and are removed when the plugin is uninstalled.
