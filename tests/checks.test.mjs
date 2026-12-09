import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inspectFile, parseCsv, pictureSize } from '../scripts/lib/files.mjs';
import { pagePattern, rate, slowerSince } from '../scripts/lib/speed.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), 'qa-pilot-checks-'));
const dataFolder = join(folder, '.data');
const execute = promisify(execFile);

const server = createServer((request, response) => {
    if (request.url === '/report.csv') {
        response.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="report.csv"' });
        response.end('club,fee\n"Accra, United",150.75\nTema Stars,99.00\n');
        return;
    }
    if (request.url === '/invoice.pdf') {
        response.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="invoice.pdf"' });
        response.end(readFileSync(join(dataFolder, 'fixtures', 'sample.pdf')));
        return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
        '<a href="/invoice.pdf" download>Download invoice</a><h1>Members</h1><p id="contact">Write to ama.mensah@example.com or call +233 24 123 4567</p>' +
            '<p class="member-name">Ama Mensah</p><a href="/report.csv" download>Download report</a>',
    );
});

// Async on purpose: the test server lives in this process, so a blocking call would stop it answering the browser.
const qaPilot = async (...args) => {
    try {
        const { stdout } = await execute(join(pluginRoot, 'bin', 'qa-pilot'), args, { cwd: folder, env: { ...process.env, QA_PILOT_DATA: dataFolder } });
        return { status: 0, json: JSON.parse(stdout) };
    } catch (error) {
        return { status: error.code, json: JSON.parse(error.stdout) };
    }
};
const evaluate = async (session, expression) => {
    const { stdout } = await execute(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${session}`, 'eval', expression], { cwd: join(folder, 'qa') });
    return JSON.parse(/### Result\s*\n([\s\S]*?)\n(?:###|$)/.exec(stdout)?.[1] ?? 'null');
};

before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    writeFileSync(
        join(folder, 'qa-pilot.yml'),
        `app: demo\nenvironments:\n  local:\n    url: http://127.0.0.1:${server.address().port}\nprivacy:\n  hide_personal_data: true\n  selectors: [.member-name]\n`,
    );
});
after(async () => {
    await qaPilot('run', 'stop');
    server.close();
});

describe('reading files', () => {
    it('reads the sample files and flags what looks wrong', { timeout: 60_000 }, async () => {
        const { json } = await qaPilot('fixtures');
        const at = (name) => join(json.folder, name);

        const pdf = await inspectFile(at('sample.pdf'));
        assert.equal(pdf.kind, 'pdf');
        assert.match(pdf.text, /QA Pilot sample document/);
        assert.deepEqual(pdf.problems, []);

        assert.deepEqual(pictureSize(readFileSync(at('sample.webp'))), { format: 'webp', width: 640, height: 400 });
        assert.deepEqual(pictureSize(readFileSync(at('sample.jpg'))), { format: 'jpeg', width: 640, height: 400 });

        assert.match((await inspectFile(at('text-named-as.png'))).problems.join(), /name says \.png/);
        assert.deepEqual((await inspectFile(at('empty.pdf'))).problems, ['The file is empty.']);

        const csv = join(folder, 'broken.csv');
        writeFileSync(csv, 'name;amount\nAma;undefined\nKofi;12;extra\n');
        const result = await inspectFile(csv);
        assert.deepEqual(result.columns, ['name', 'amount']);
        assert.match(result.problems.join(' '), /different number of columns/);
        assert.match(result.problems.join(' '), /undefined/);
    });

    it('splits CSV on the separator the header uses, keeping quoted text whole', () => {
        assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n'), [
            ['a', 'b'],
            ['x, y', 'say "hi"'],
        ]);
        assert.deepEqual(parseCsv('a;b\n1,5;2\n'), [
            ['a', 'b'],
            ['1,5', '2'],
        ]);
    });
});

describe('page speed figures', () => {
    it('groups pages by pattern, rates them and finds pages that got slower', () => {
        assert.equal(pagePattern('/app/cases/12?tab=charges'), '/app/cases/:id');
        assert.deepEqual(rate({ ttfb: 200, lcp: 4500, cls: 0.02 }), { rating: 'poor', because: ['lcp 4.5 s'] });
        assert.deepEqual(rate({ ttfb: 200, lcp: 1200, cls: 0.02 }).rating, 'good');
        assert.deepEqual(slowerSince([{ page: '/cases', lcp: 2600, ttfb: 300, cls: 0 }], [{ page: '/cases', lcp: 1200, ttfb: 290, cls: 0 }]), [
            { page: '/cases', figure: 'lcp', before: 1200, now: 2600 },
        ]);
    });
});

describe('in the browser', () => {
    it('covers personal data, stretches text, and measures page loads', { timeout: 120_000 }, async () => {
        const started = await qaPilot('run', 'start', '--feature', 'Members', '--start', '/');
        assert.equal(started.status, 0, JSON.stringify(started.json));
        const { session } = started.json;

        let covered = 0;
        for (let attempt = 0; attempt < 20 && covered < 2; attempt++) {
            covered = await evaluate(session, "() => CSS.highlights.get('qa-pilot-private')?.size ?? 0");
        }
        assert.equal(covered, 2, 'the email address and the phone number are covered');
        assert.equal(await evaluate(session, "() => getComputedStyle(document.querySelector('.member-name')).filter"), 'blur(8px)');

        assert.equal((await qaPilot('evidence', 'start', '1.1')).status, 0);
        const finished = await qaPilot('evidence', 'finish', '1.1');
        assert.equal(finished.status, 0, JSON.stringify(finished.json));
        assert.ok(finished.json.pagesMeasured >= 1, 'the start page was measured');
        const loads = JSON.parse(readFileSync(join(folder, started.json.runDirectory, finished.json.speed), 'utf8'));
        assert.equal(loads[0].path, '/');
        assert.equal(typeof loads[0].ttfb, 'number');

        const speed = await qaPilot('speed');
        assert.equal(speed.status, 0, JSON.stringify(speed.json));
        assert.equal(speed.json.pages[0].page, '/');
        assert.ok(existsSync(join(folder, started.json.runDirectory, 'speed.json')));

        assert.equal((await qaPilot('text', 'pseudo')).status, 0);
        let heading = '';
        for (let attempt = 0; attempt < 20 && !heading.includes('⟦'); attempt++) {
            heading = await evaluate(session, "() => document.querySelector('h1').textContent");
        }
        assert.match(heading, /^⟦Mémbérs ·+⟧$/);
        assert.equal((await qaPilot('run', 'stop')).status, 0);
    });

    it('lets a saved test read a downloaded CSV', { timeout: 120_000 }, async () => {
        const tests = join(folder, 'qa', 'tests', 'members');
        mkdirSync(tests, { recursive: true });
        writeFileSync(join(tests, 'qa-pilot.json'), JSON.stringify({ feature: 'Members', role: null, environment: 'local', startPath: '/' }));
        writeFileSync(
            join(tests, 'download.spec.ts'),
            `import { expect, test } from '../fixtures';
import { readDownload } from '../downloads';

test('report-lists-fees', async ({ page }) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download report' }).click()]);
    const report = await readDownload(download);
    expect(report.kind).toBe('csv');
    expect(report.rows).toEqual([['club', 'fee'], ['Accra, United', '150.75'], ['Tema Stars', '99.00']]);
});

test('invoice-pdf-has-its-text', async ({ page }) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download invoice' }).click()]);
    const invoice = await readDownload(download);
    expect(invoice.kind).toBe('pdf');
    expect(invoice.pages).toHaveLength(1);
    expect(invoice.text).toContain('QA Pilot sample document');
});
`,
        );
        const result = await qaPilot('rerun', 'members');
        assert.equal(result.status, 0, JSON.stringify(result.json));
        assert.deepEqual(
            result.json.features[0].tests.map((test) => test.outcome),
            ['passed', 'passed'],
        );
    });
});
