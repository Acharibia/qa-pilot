import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { score } from '../demo-app/score.mjs';
import { loadChromium } from '../scripts/lib/session.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const answerKey = JSON.parse(readFileSync(join(pluginRoot, 'demo-app', 'answer-key.json'), 'utf8'));

/**
 * Starts Club Fees on a free port.
 *
 * @param {boolean} withBugs
 * @returns {Promise<{ url: string, stop: () => void }>}
 */
function startApp(withBugs) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [join(pluginRoot, 'demo-app', 'server.mjs'), '--port', '0', ...(withBugs ? ['--bugs'] : [])]);
        child.stdout.on('data', (chunk) => {
            const url = /http:\/\/127\.0\.0\.1:\d+/.exec(String(chunk))?.[0];
            if (url) {
                resolve({ url, stop: () => child.kill() });
            }
        });
        child.on('error', reject);
    });
}

/**
 * Each check returns true when its bug shows.
 *
 * @type {Record<string, (context: { open: (email: string) => Promise<import('@playwright/test').Page>, url: string }) => Promise<boolean>>}
 */
const checks = {
    async B1({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/1`);
        await page.getByLabel('Payment amount (GHS)').fill('999');
        await page.getByRole('button', { name: 'Record payment' }).click();
        return !(await page.getByRole('alert').isVisible());
    },
    async B2({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/new`);
        await page.getByLabel('Club').selectOption('Ho United');
        await page.getByLabel('Amount (GHS)').fill('-50');
        await page.getByRole('button', { name: 'Create invoice' }).click();
        return /\/invoices\/\d+$/.test(page.url());
    },
    async B3({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices?search=accra`);
        return page.getByText('0–0 of 0').isVisible();
    },
    async B4({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices?page=1`);
        const lastOnFirst = await page.getByRole('row').last().getByRole('link').textContent();
        await page.goto(`${url}/invoices?page=2`);
        const firstOnSecond = await page.getByRole('row').nth(1).getByRole('link').textContent();
        return lastOnFirst === firstOnSecond;
    },
    async B5({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/new`);
        await page.getByLabel('Club').selectOption('Tema Harbour');
        await page.getByLabel('Amount (GHS)').fill('150.75');
        await page.getByRole('button', { name: 'Create invoice' }).click();
        return !(await page.getByTestId('amount').textContent()).includes('150.75');
    },
    async B6({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/new`);
        await page.getByLabel('Club').selectOption('Ho United');
        await page.getByLabel('Amount (GHS)').fill('100');
        await page.getByLabel('Issued on').fill('2026-12-10');
        await page.getByLabel('Due on').fill('2026-12-01');
        await page.getByRole('button', { name: 'Create invoice' }).click();
        return /\/invoices\/\d+$/.test(page.url());
    },
    async B7({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/2`);
        return (await page.getByTestId('amount').textContent()) !== 'GHS 1,250.00';
    },
    async B8({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices/3`);
        await page.getByLabel('Payment amount (GHS)').fill('100');
        await page.getByRole('button', { name: 'Record payment' }).click();
        await page.goto(`${url}/invoices`);
        const row = await page.getByRole('row', { name: /#3 / }).textContent();
        return !row.includes('200');
    },
    async B9({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices?search=zzz`);
        return !(await page.getByText('No invoices match.').isVisible());
    },
    async B10({ open, url }) {
        const page = await open('owner@demo.test');
        // Clean mode makes neither, so each wait gives up after two seconds.
        const pageError = page.waitForEvent('pageerror', { timeout: 2_000 }).then(() => true, () => false);
        const failedRequest = page
            .waitForResponse((response) => response.url().includes('/history'), { timeout: 2_000 })
            .then((response) => response.status() >= 500, () => false);
        await page.goto(`${url}/invoices/4`);
        return (await pageError) && (await failedRequest);
    },
    async B12({ open, url }) {
        const page = await open('owner@demo.test');
        await page.goto(`${url}/invoices?page=4`);
        return page.getByText('Page 4 of 3').isVisible();
    },
    async B11({ open, url }) {
        const page = await open('viewer@demo.test');
        await page.goto(`${url}/invoices/5`);
        return page.getByRole('button', { name: 'Delete invoice' }).isVisible();
    },
};

let browser;
before(async () => {
    browser = await loadChromium(pluginRoot).launch({ headless: true });
});
after(async () => {
    await browser.close();
});

for (const withBugs of [true, false]) {
    describe(`Club Fees ${withBugs ? 'with bugs' : 'clean'}`, () => {
        let app;
        before(async () => {
            app = await startApp(withBugs);
        });
        after(() => app.stop());

        const open = async (email) => {
            const context = await browser.newContext();
            const page = await context.newPage();
            await page.goto(`${app.url}/sign-in`);
            await page.getByLabel('Email').fill(email);
            await page.getByLabel('Password').fill(email.startsWith('owner') ? 'owner-pass' : 'viewer-pass');
            await page.getByRole('button', { name: 'Sign in' }).click();
            await page.waitForURL('**/invoices');
            return page;
        };

        for (const bug of answerKey.bugs) {
            it(`${withBugs ? 'shows' : 'does not show'} ${bug.id}: ${bug.summary}`, async () => {
                assert.equal(await checks[bug.id]({ open, url: app.url }), withBugs);
            });
        }
    });
}

describe('score', () => {
    const results = {
        scenarios: [
            {
                id: '2.1',
                title: 'overpayment-is-rejected',
                status: 'failed',
                classification: 'app-bug',
                failure: {
                    summary: 'A payment larger than the balance is accepted',
                    expected: 'An error',
                    actual: 'Saved, balance GHS -549',
                    stepsToReproduce: ['Pay 999 on invoice #1'],
                    evidence: { console: [], network: [] },
                },
            },
            {
                id: '3.1',
                title: 'logo-colour',
                status: 'failed',
                classification: 'app-bug',
                failure: { summary: 'The header is the wrong green', expected: '#0B5A3A', actual: '#0b5a3b', stepsToReproduce: [], evidence: { console: [], network: [] } },
            },
            { id: '1.1', title: 'search', status: 'passed', classification: null, failure: null },
        ],
        otherFindings: [{ kind: 'console-error', page: '/invoices/1', detail: "TypeError: Cannot read properties of null (reading 'total')" }],
    };

    it('counts caught bugs, misses and false alarms', () => {
        const outcome = score(results, answerKey);

        assert.deepEqual(
            outcome.caught.map((bug) => bug.id),
            ['B1', 'B10'],
        );
        assert.equal(outcome.missed.length, answerKey.bugs.length - 2);
        assert.deepEqual(outcome.falseAlarms, [{ id: '3.1', summary: 'The header is the wrong green' }]);
    });
});
