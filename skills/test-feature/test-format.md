# Generated test format

This follows Playwright's own generator rules (one test per file, steps as comments, an assertion for every expect), so engineers can keep working on the tests with Playwright's tools.

One file per scenario, at `qa/tests/<feature>/<scenario-name>.spec.ts`:

```ts
// spec: specs/<feature>.plan.md
// seed: tests/seed.spec.ts
import { test, expect } from '../fixtures';

test.use({ startPath: '/app/accra-amateur-fa/clubs' });

test.describe('Searching clubs', () => {
    test('search-by-club-name', async ({ page }) => {
        // 1. Type 'Jackiehaven' into the clubs search box
        await page.getByRole('searchbox', { name: 'Search' }).fill('Jackiehaven');
        await expect(page.getByText('1–1 of 1')).toBeVisible();
        await expect(page.getByRole('row', { name: /Jackiehaven United/ })).toBeVisible();
    });
});
```

- `../fixtures` opens `startPath` logged in, inside the app's allowed sites, the same way the QA run did. Use the path the run started on.
- The `test.describe` name is the plan's group name without its number, and the test name is the scenario's kebab-case name. The report and `qa-pilot rerun` match on this name.
- Each step starts with a `// N. <step text>` comment from the plan. Under it, put the code `playwright-cli` printed after your action ("Ran Playwright code"). It is already in locator form.
- Each `- expect:` line becomes an assertion. Use `toBeVisible`, `toHaveText`, `toHaveValue`, `toBeChecked`, `toHaveURL` or `toMatchAriaSnapshot`, which Playwright retries until they pass, so no waits are needed.
  - Get a locator for an element with `playwright-cli --raw generate-locator <ref>`.
  - When checking an element's text, use a locator that doesn't contain that text (a role, label or test id). Otherwise use `toBeVisible`.
- Names of records the test creates must be unique on every run: `` const name = `QA ${Date.now()} Invoice`; `` rather than the run's fixed name.
- Never use `waitForTimeout`, `networkidle`, `test.only` or `test.skip`, and avoid `if` statements in tests.

## A test for a known bug

When the scenario found an app bug, the test asserts what **should** happen and is marked as an expected failure:

```ts
test('overpayment-is-rejected', async ({ page }) => {
    test.fail(true, 'Known bug: a payment larger than the amount owed is accepted (QA Pilot run 20261202-1430-invoice-payments)');
    // 1. …
    await expect(page.getByRole('alert')).toHaveText(/can't be more than/);
});
```

It passes while the bug is there. When the bug is fixed, `qa-pilot rerun` reports it as `known-bug-now-passes`. That's the signal to confirm the fix and, with the tester's agreement, remove the `test.fail` line.
