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
- **After a save that should be refused, wait for the save's response before checking for messages.** Otherwise the check can pass on the page as it was before the save:
  ```ts
  const saved = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/cases'));
  await page.getByRole('button', { name: 'Open case' }).click();
  await saved;
  await expect(page.getByRole('dialog').getByText('Say what the case is about.')).toBeVisible();
  ```
- **Check messages by their exact text**, as the app words them (from the page, or the app's code if the tester has it). A loose pattern such as `/required|choose/i` matches a "Choose…" placeholder and passes when it shouldn't.
- Choose things the way a user does. If only the keyboard works (a bug), the bug's test uses the mouse, and other tests that need that step use the keyboard, with a comment pointing to the bug's test.
- Upload files with `setInputFiles` on the upload's file input, using the sample files copied next to the tests: copy the ones the tests need from `qa-pilot fixtures` into `qa/tests/<feature>/files/` and use `join(__dirname, 'files', 'sample.pdf')`.

## Time, two people and network trouble

- **Time:** set the browser's clock before the page loads the feature, then move it:
  ```ts
  await page.clock.install({ time: new Date('2027-01-31T23:58:00') });
  await page.reload();
  // …
  await page.clock.fastForward('02:00'); // two minutes later: past midnight
  ```
  A rule the server checks can't be tested this way. Keep it out of the saved tests unless the app's own test-time hook can be called from the test, and say so in the test's comment.
- **Two people:** `asRole` opens another browser logged in as a role (the same role too), using its saved login. Both pages stay open until the test ends.
  ```ts
  test('second-save-is-told-the-case-changed', async ({ page, asRole }) => {
      const other = await asRole('owner', '/app/accra-amateur-fa/discipline/cases/12');
      // 1. Both open the case; the first saves a new summary
      // 2. The second saves without reloading
      await expect(other.getByRole('alert')).toHaveText(/changed since you opened it/);
  });
  ```
- **Network trouble:**
  ```ts
  await page.context().setOffline(true);           // offline
  await page.route('**/api/cases*', (route) => route.fulfill({ status: 500, body: '{}' }));   // one request fails
  await page.route('**/cases', async (route) => { await new Promise((done) => setTimeout(done, 3000)); await route.fallback(); }); // slow
  ```
  Use `page.route`, not `page.context().route`, so the test never replaces the guard that keeps it inside the app.

## Downloads

Check a download's contents with `readDownload` from `../downloads`. It reads a PDF's text (`pages`, `text`), a CSV's `rows`, or plain `text`:

```ts
import { readDownload } from '../downloads';

const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
const invoice = await readDownload(download);
expect(invoice.kind).toBe('pdf');
expect(invoice.text).toContain('GHS 1,234.50');
expect(invoice.text).toContain('VOID');
```

## Shared steps

When several tests need the same set-up, such as creating the record they work on, put it in a helper file in the feature's folder (for example `qa/tests/<feature>/helpers.ts`, not ending in `.spec.ts`) and import it. Each test still creates its own data, with a unique name, and never depends on another test having run first. Keep assertions that a scenario promises in the test itself, not in a helper, so the scenario can be read in one file.

```ts
// qa/tests/discipline-cases/helpers.ts
import { expect, type Page } from '@playwright/test';

export const uniqueName = (what: string): string => `QA ${Date.now()} ${what}`;

export async function openCase(page: Page, summary: string): Promise<void> {
    await page.getByRole('button', { name: 'Open a case' }).click();
    await page.getByRole('textbox', { name: 'What it is about' }).fill(summary);
    await page.getByRole('button', { name: 'Open case' }).click();
    await expect(page).toHaveURL(/\/cases\/\d+$/);
}
```

## A test for a known bug

When the scenario found an app bug, the test asserts what **should** happen and is marked as an expected failure. Mark the assertion that shows the bug with `// bug: <what it shows>` at the end of its line or on the line above it:

```ts
test('overpayment-is-rejected', async ({ page }) => {
    test.fail(true, 'Known bug: a payment larger than the amount owed is accepted (QA Pilot run 20261202-1430-invoice-payments)');
    // 1. …
    await expect(page.getByRole('alert')).toHaveText(/can't be more than/); // bug: the overpayment is accepted
});
```

`qa-pilot rerun` checks that the test failed on that line. If it failed anywhere else, for example at an earlier step, it reports `known-bug-elsewhere`, because the test then says nothing about the bug.

It passes while the bug is there. When the bug is fixed, `qa-pilot rerun` reports it as `known-bug-now-passes`. That's the signal to confirm the fix and, with the tester's agreement, remove the `test.fail` line.
