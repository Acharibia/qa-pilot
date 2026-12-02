// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
// The seed lands on the run's start page, logged in (see fixtures.ts). When QA Pilot is
// exploring, it pauses there so Claude can drive the browser with playwright-cli.
import { test } from './fixtures';

test('seed', async ({ page }) => {
    if (process.env.QA_PILOT_EXPLORE === '1') {
        await page.pause();
    }
});
