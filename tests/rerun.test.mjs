import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-rerun-'));
const run = promisify(execFile);
const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<h1>Clubs</h1><p>Accra United</p>');
});

// Async on purpose: the test server lives in this process, so a blocking call would stop it answering the browser.
const qaPilot = async (...args) => {
    try {
        const { stdout } = await run(join(pluginRoot, 'bin', 'qa-pilot'), args, { cwd: folder, env: { ...process.env, QA_PILOT_DATA: join(folder, '.data') } });
        return { status: 0, json: JSON.parse(stdout) };
    } catch (error) {
        return { status: error.code, json: JSON.parse(error.stdout) };
    }
};

before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    writeFileSync(join(folder, 'qa-pilot.yml'), `app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:${server.address().port}\n`);
    const tests = join(folder, 'qa', 'tests', 'clubs');
    mkdirSync(tests, { recursive: true });
    writeFileSync(join(tests, 'qa-pilot.json'), JSON.stringify({ feature: 'Clubs', role: null, environment: 'local', startPath: '/clubs', lastRun: null, createsData: 'nothing; it only reads' }));
    writeFileSync(
        join(tests, 'clubs.spec.ts'),
        `// spec: specs/clubs.plan.md
// seed: tests/seed.spec.ts
import { test, expect } from '../fixtures';

test.use({ startPath: '/clubs' });

test.describe('Clubs', () => {
    test('lists-clubs', async ({ page }) => {
        await expect(page.getByRole('heading', { name: 'Clubs' })).toBeVisible();
        await expect(page).toHaveURL(/\\/clubs$/);
    });
    test('shows-teams-heading', async ({ page }) => {
        await expect(page.getByRole('heading', { name: 'Teams' })).toBeVisible({ timeout: 1000 });
    });
    test('known-bug-still-there', async ({ page }) => {
        test.fail(true, 'Known bug: the fix banner never shows (QA Pilot run demo)');
        await expect(page.getByText('Fixed')).toBeVisible({ timeout: 1000 }); // bug: the banner never shows
    });
    test('known-bug-fails-earlier', async ({ page }) => {
        test.fail(true, 'Known bug: the fix banner never shows (QA Pilot run demo)');
        await expect(page.getByRole('heading', { name: 'Fixtures' })).toBeVisible({ timeout: 1000 });
        // bug: the banner never shows
        await expect(page.getByText('Fixed')).toBeVisible({ timeout: 1000 });
    });
    test('known-bug-now-fixed', async ({ page }) => {
        test.fail(true, 'Known bug: the club list was empty (QA Pilot run demo)');
        await expect(page.getByText('Accra United')).toBeVisible();
    });
});
`,
    );
});
after(() => server.close());

describe('qa-pilot rerun', () => {
    it("tells passing tests, failures and known bugs apart", { timeout: 120_000 }, async () => {
        const result = await qaPilot('rerun', 'clubs');
        const [feature] = result.json.features;
        const outcome = Object.fromEntries(feature.tests.map((test) => [test.title, test.outcome]));

        assert.equal(result.status, 1, 'a failing test fails the rerun');
        assert.deepEqual(outcome, {
            'lists-clubs': 'passed',
            'shows-teams-heading': 'failing',
            'known-bug-still-there': 'known-bug',
            'known-bug-fails-earlier': 'known-bug-elsewhere',
            'known-bug-now-fixed': 'known-bug-now-passes',
        });
        const earlier = feature.tests.find((test) => test.title === 'known-bug-fails-earlier');
        assert.match(earlier.failedAt, /clubs\.spec\.ts:\d+$/);
        assert.match(earlier.bugCheck, /not at the line marked/);
        assert.equal(feature.createsData, 'nothing; it only reads');
        assert.match(feature.tests.find((test) => test.title === 'shows-teams-heading').error, /Teams/);
        assert.ok(existsSync(join(folder, feature.report)), "Playwright's HTML report is kept");
    });

    it('repeats tests to check they are stable', { timeout: 120_000 }, async () => {
        const result = await qaPilot('rerun', 'clubs', '--repeat', '2', '--grep', 'lists-clubs');
        const [feature] = result.json.features;

        assert.equal(result.status, 0, JSON.stringify(result.json));
        assert.equal(feature.tests.length, 1);
        assert.deepEqual(feature.tests[0].attempts, ['passed', 'passed']);
        assert.equal(feature.tests[0].outcome, 'passed');
    });

    it('runs one test by name, with a trace', { timeout: 120_000 }, async () => {
        const result = await qaPilot('rerun', 'clubs', '--test', 'known-bug-still-there', '--trace');
        const [feature] = result.json.features;
        assert.deepEqual(
            feature.tests.map((test) => [test.title, test.outcome]),
            [['known-bug-still-there', 'known-bug']],
        );
        const missing = await qaPilot('rerun', 'clubs', '--test', 'no-such-test');
        assert.match(missing.json.features[0].error, /No test called "no-such-test"/);
    });

    it('names the features that have tests when asked for one that has none', async () => {
        const result = await qaPilot('rerun', 'invoices');
        assert.equal(result.status, 1);
        assert.match(result.json.error, /Known: clubs/);
    });
});
