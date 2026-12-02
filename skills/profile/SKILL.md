---
description: Create, show or change the QA Pilot app profile (qa-pilot.yml) — the app's environments, hosts never to test, user roles and how to tell they are logged in, pages to avoid and known quirks. Use when the tester sets up a new app for testing, asks what QA Pilot knows about an app, or wants to change a URL, role or rule.
---

# The app profile

The profile is `qa-pilot.yml` in the app's folder; commands find it from that folder or any folder inside it (or a path the tester gives, passed as `--profile <path>`). It saves the answers that stay the same between tests, so a test only has to ask about the feature.

Always run QA Pilot commands with the plugin's data folder:
`QA_PILOT_DATA="${CLAUDE_PLUGIN_DATA}" qa-pilot <command>`

## When there is no profile yet

1. Run `qa-pilot profile init` to copy the template, then fill it in by asking the tester — a few questions at a time, offering sensible defaults:
   - The app's name, and each environment they test on with its URL (staging, UAT, local). Which one is the default.
   - The production address, which goes in `forbidden_hosts`. If they don't know it, add the app's public domain and tell them.
   - Whether the app needs a login. If it does, the kinds of user they test as (for example owner, admin, member) — each becomes a role with a one-line description.
   - For each role: the login page path, a page only a logged-in user can open, and the path the app sends logged-out users to. If they don't know, open the app with `playwright-cli` and find out: load the check page without logging in and see where you end up.
   - Pages or actions to stay away from, and anything odd testers should know.
   - Anything that covers the app's buttons in the browser, such as a chat widget or cookie banner, for `hide_selectors`. Development overlays such as Herd's badge are hidden already.
   - Requests that aren't the app's own and shouldn't count as evidence (analytics, for example), for `ignore_requests`.
   - At least two roles when the app has permissions: one that should be able to use the features they test, and one that shouldn't, so permission checks can be tried.
2. Never write passwords, tokens or personal data into the profile. Logins are captured separately with `/qa-pilot:login`.
3. Run `qa-pilot profile validate` and fix every problem it lists.
4. Run `qa-pilot profile show` and show the tester the summary. Offer to save a login for each role now.

## When the profile exists

- To show it: `qa-pilot profile show`.
- To change it: edit `qa-pilot.yml` directly, keeping its comments, then run `qa-pilot profile validate`.
- An environment marked `production: true`, or whose host is in `forbidden_hosts`, is refused. Don't work around that; tell the tester QA Pilot only tests non-production environments.

If the tester keeps profiles for several apps, suggest one folder per app (or a shared team repo of profiles) and pass `--profile` when needed.
