# QA Pilot workspace

QA Pilot keeps this app's test plans and runs here.

- `specs/`: test plans, one Markdown file per feature (`<feature>.plan.md`)
- `tests/`: Playwright tests. `fixtures.ts` and `seed.spec.ts` are managed by QA Pilot.
- `runs/`: one folder per test run, with screenshots, traces, video and results

`playwright.config.ts`, `tests/fixtures.ts`, `tests/seed.spec.ts` and the `node_modules` link are rewritten at the start of every run.
