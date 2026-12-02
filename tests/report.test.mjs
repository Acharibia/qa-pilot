import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageTrace } from '../scripts/evidence.mjs';
import { loadResults } from '../scripts/lib/results.mjs';

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/**
 * @param {Partial<Record<string, any>>} overrides
 */
function scenario(overrides) {
    return {
        id: '1.1',
        title: 'add-invoice',
        group: 'Invoices',
        priority: 'P0',
        kind: 'happy path',
        covers: ['AC1'],
        status: 'passed',
        classification: null,
        severity: null,
        reproducibility: null,
        blockedReason: null,
        steps: [{ n: 1, action: 'Click "New invoice"', expected: ['The form opens'], actual: 'It opened', status: 'passed', screenshot: 'screenshots/1.1-01.png', byTester: false }],
        failure: null,
        video: null,
        trace: null,
        console: null,
        network: null,
        ...overrides,
    };
}

const failure = (summary) => ({
    summary,
    expected: 'An error explains the limit',
    actual: 'It was saved <script>alert(1)</script>',
    stepsToReproduce: ['Open an invoice', 'Pay too much'],
    suspectedCause: 'A guess: the server does not check the amount',
    evidence: { screenshots: [], console: [], network: [{ method: 'POST', url: '/payments', status: 200, durationMs: 120, excerpt: '{"balance":-200}' }] },
});

function sampleResults() {
    return {
        version: 1,
        run: {
            id: '20261202-1430-invoices',
            feature: 'Invoices',
            app: 'demo',
            appName: 'Demo',
            environment: 'staging',
            baseUrl: 'https://staging.example.com',
            role: 'owner',
            startedAt: '2026-12-02T14:30:00.000Z',
            finishedAt: '2026-12-02T14:40:00.000Z',
        },
        input: { description: 'Invoices', acceptanceCriteria: ['AC1: invoices can be added'], depth: 'full' },
        plan: null,
        summary: { passed: 1, failed: 2, blocked: 0, skipped: 0 },
        scenarios: [
            scenario({}),
            scenario({ id: '2.1', title: 'overpayment', status: 'failed', classification: 'app-bug', severity: 'major', reproducibility: '3 of 3', failure: failure('Overpayment is accepted') }),
            scenario({ id: '2.2', title: 'refund-rules', status: 'failed', classification: 'spec-unclear', failure: failure('Refund limit is not specified') }),
        ],
        otherFindings: [],
        notCovered: [],
        createdData: [],
    };
}

/**
 * @param {any} results
 */
function makeRun(results) {
    const runDirectory = mkdtempSync(join(tmpdir(), 'qa-pilot-report-'));
    mkdirSync(join(runDirectory, 'screenshots'));
    writeFileSync(join(runDirectory, 'screenshots', '1.1-01.png'), PIXEL_PNG);
    writeFileSync(join(runDirectory, 'results.json'), JSON.stringify(results));
    return runDirectory;
}

describe('results check', () => {
    it('accepts complete results', () => {
        const { problems, missingFiles } = loadResults({ pluginRoot, runDirectory: makeRun(sampleResults()) });
        assert.deepEqual(problems, []);
        assert.deepEqual(missingFiles, []);
    });

    it('explains what is wrong in plain terms', () => {
        const results = sampleResults();
        delete results.run.role;
        results.scenarios[0].status = 'great';
        results.scenarios[1].classification = null;

        const { problems } = loadResults({ pluginRoot, runDirectory: makeRun(results) });

        assert.ok(problems.includes('run: missing "role"'), problems.join('\n'));
        assert.ok(problems.some((problem) => problem.startsWith('scenarios.0.status: must be one of')), problems.join('\n'));
        assert.ok(problems.some((problem) => problem.startsWith('scenarios.1.classification')), problems.join('\n'));
    });

    it('catches a summary that disagrees with the scenarios, and missing files', () => {
        const results = sampleResults();
        results.summary.passed = 3;
        results.scenarios[0].video = 'evidence/1.1.webm';

        const { problems } = loadResults({ pluginRoot, runDirectory: makeRun(results) });
        assert.ok(problems.some((problem) => problem.includes('summary.passed is 3 but 1 scenario(s) are passed')));

        results.summary.passed = 1;
        const { missingFiles } = loadResults({ pluginRoot, runDirectory: makeRun(results) });
        assert.deepEqual(missingFiles, ['evidence/1.1.webm']);
    });
});

describe('qa-pilot report', () => {
    it('writes a self-contained report and a write-up per bug and question', () => {
        const runDirectory = makeRun(sampleResults());

        const output = JSON.parse(execFileSync(join(pluginRoot, 'bin', 'qa-pilot'), ['report', '--run', runDirectory], { encoding: 'utf8' }));
        const html = readFileSync(join(runDirectory, 'report.html'), 'utf8');

        assert.equal(output.ok, true);
        assert.match(html, /Needs attention/);
        assert.match(html, /Overpayment is accepted/);
        assert.match(html, /src="data:image\/png;base64,/, 'screenshots are embedded');
        assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/, 'page content is escaped');
        assert.deepEqual(readdirSync(join(runDirectory, 'bugs')).sort(), ['bug-2.1-overpayment-is-accepted.md', 'question-2.2-refund-limit-is-not-specified.md']);
        const bug = readFileSync(join(runDirectory, 'bugs', 'bug-2.1-overpayment-is-accepted.md'), 'utf8');
        assert.match(bug, /^# \[Major\] Overpayment is accepted/);
        assert.match(bug, /\*\*Reproduces:\*\* 3 of 3/);
        assert.match(bug, /POST \/payments → 200 \(120 ms\)/);
    });

    it('shows a repeat of an earlier cause briefly, without a second write-up', () => {
        const results = sampleResults();
        results.summary.failed = 3;
        results.scenarios.push(
            scenario({ id: '2.3', title: 'overpayment-on-detail-page', status: 'failed', classification: 'app-bug', severity: 'major', reproducibility: '2 of 2', duplicateOf: '2.1', failure: failure('Also accepted from the invoice page') }),
        );
        const runDirectory = makeRun(results);

        execFileSync(join(pluginRoot, 'bin', 'qa-pilot'), ['report', '--run', runDirectory], { encoding: 'utf8' });
        const html = readFileSync(join(runDirectory, 'report.html'), 'utf8');

        assert.match(html, /Same cause as <a href="#scenario-2\.1">2\.1<\/a>/);
        assert.equal(readdirSync(join(runDirectory, 'bugs')).filter((name) => name.startsWith('bug-2.3')).length, 0);
    });

    it('refuses to make a report from results that need fixing', () => {
        const results = sampleResults();
        results.summary.failed = 0;
        const run = spawnSync(join(pluginRoot, 'bin', 'qa-pilot'), ['report', '--run', makeRun(results)], { encoding: 'utf8' });

        assert.equal(run.status, 1);
        assert.match(JSON.parse(run.stdout).problems.join('\n'), /summary.failed/);
    });
});

describe('packageTrace', () => {
    it('lays the trace out the way the trace viewer expects', () => {
        const traces = mkdtempSync(join(tmpdir(), 'qa-pilot-traces-'));
        writeFileSync(join(traces, 'trace-123.trace'), '{}');
        writeFileSync(join(traces, 'trace-123.network'), '{}');
        mkdirSync(join(traces, 'resources'));
        writeFileSync(join(traces, 'resources', 'abc'), 'x');
        const target = join(mkdtempSync(join(tmpdir(), 'qa-pilot-zip-')), '1.1-trace.zip');

        assert.equal(packageTrace(traces, 'trace-123', target), null);
        const listing = execFileSync('unzip', ['-l', target], { encoding: 'utf8' });
        assert.match(listing, /trace\.trace/);
        assert.match(listing, /trace\.network/);
        assert.match(listing, /resources\/abc/);
    });
});

describe('results-format.md', () => {
    it('shows an example that passes the check the report applies', () => {
        const markdown = readFileSync(join(pluginRoot, 'skills', 'test-feature', 'results-format.md'), 'utf8');
        const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(markdown)[1]);

        const { problems } = loadResults({ pluginRoot, runDirectory: makeRun(example) });

        assert.deepEqual(problems, []);
    });
});
