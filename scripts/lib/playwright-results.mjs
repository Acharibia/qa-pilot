/**
 * @typedef {{
 *   file: string,
 *   title: string,
 *   describe: string[],
 *   expectedStatus: 'passed' | 'failed' | 'skipped' | 'timedOut' | 'interrupted',
 *   status: 'expected' | 'unexpected' | 'flaky' | 'skipped',
 *   outcome: 'passed' | 'failing' | 'flaky' | 'known-bug' | 'known-bug-elsewhere' | 'known-bug-now-passes' | 'skipped',
 *   attempts: string[],
 *   error: string | null,
 *   failedAt: { file: string, line: number }[],
 *   bugCheck?: string,
 * }} TestOutcome
 */

/**
 * Flattens Playwright's JSON report into one entry per test, and says what each result
 * means for the tester. Tests marked test.fail() hold known bugs: they "pass" while the bug
 * is still there, and fail once the app is fixed.
 *
 * @param {any} report the parsed output of Playwright's json reporter
 * @returns {TestOutcome[]}
 */
export function summarizeReport(report) {
    /** @type {TestOutcome[]} */
    const outcomes = [];

    const walk = (suite, describe) => {
        const titles = suite.title && !suite.title.endsWith('.ts') ? [...describe, suite.title] : describe;
        for (const spec of suite.specs ?? []) {
            for (const test of spec.tests ?? []) {
                const attempts = (test.results ?? []).map((result) => result.status);
                const firstError = (test.results ?? []).find((result) => result.error)?.error;
                const failedAt = (test.results ?? [])
                    .map((result) => result.errors?.find((error) => error.location)?.location ?? result.error?.location)
                    .filter(Boolean)
                    .map((location) => ({ file: location.file, line: location.line }));
                outcomes.push({
                    file: spec.file,
                    title: spec.title,
                    describe: titles,
                    expectedStatus: test.expectedStatus,
                    status: test.status,
                    outcome: outcomeOf(test.expectedStatus, test.status),
                    attempts,
                    error: firstError ? stripAnsi(firstError.message ?? String(firstError)).split('\n').slice(0, 6).join('\n') : null,
                    failedAt,
                });
            }
        }
        for (const child of suite.suites ?? []) {
            walk(child, titles);
        }
    };
    for (const suite of report.suites ?? []) {
        walk(suite, []);
    }
    return outcomes;
}

/**
 * Merges repeated runs of the same test (--repeat-each) into one entry: stable only if
 * every attempt agreed.
 *
 * @param {TestOutcome[]} outcomes
 * @returns {TestOutcome[]}
 */
export function mergeRepeats(outcomes) {
    /** @type {Map<string, TestOutcome>} */
    const merged = new Map();
    for (const outcome of outcomes) {
        const key = `${outcome.file}::${outcome.describe.join(' › ')}::${outcome.title}`;
        const existing = merged.get(key);
        if (!existing) {
            merged.set(key, { ...outcome, attempts: [...outcome.attempts], failedAt: [...(outcome.failedAt ?? [])] });
            continue;
        }
        existing.attempts.push(...outcome.attempts);
        existing.failedAt.push(...(outcome.failedAt ?? []));
        existing.error ??= outcome.error;
        if (existing.outcome !== outcome.outcome) {
            existing.outcome = 'flaky';
            existing.status = 'flaky';
        }
    }
    return [...merged.values()];
}

/** Marks the assertion that shows a known bug, at the end of its line or on the line above it. */
const BUG_MARKER = /\/\/\s*bug\b/i;

/**
 * Checks that each known-bug test failed where its bug is checked: on a line marked
 * "// bug: …" (or just below such a line). A known-bug test that failed anywhere else, for
 * example an earlier step that no longer works, says nothing about the bug, so it becomes
 * known-bug-elsewhere.
 *
 * @param {TestOutcome[]} outcomes
 * @param {(file: string) => string | null} readFile
 * @returns {TestOutcome[]}
 */
export function checkKnownBugs(outcomes, readFile) {
    return outcomes.map((outcome) => {
        if (outcome.outcome !== 'known-bug') {
            return outcome;
        }
        const failures = outcome.failedAt ?? [];
        const isMarked = ({ file, line }) => {
            const lines = (readFile(file) ?? '').split('\n');
            return BUG_MARKER.test(lines[line - 1] ?? '') || /^\s*\/\/\s*bug\b/i.test(lines[line - 2] ?? '');
        };
        const testSource = failures[0] ? readFile(failures[0].file) : null;
        if (failures.length === 0 || testSource === null) {
            return { ...outcome, bugCheck: 'The failure has no location, so it can\'t be checked against the bug.' };
        }
        const unmarked = failures.filter((failure) => !isMarked(failure));
        if (unmarked.length === 0) {
            return outcome;
        }
        if (!BUG_MARKER.test(testSource)) {
            return { ...outcome, bugCheck: 'No line is marked "// bug:", so whether it failed at the bug was not checked.' };
        }
        const where = [...new Set(unmarked.map(({ file, line }) => `${file.split('/').at(-1)}:${line}`))].join(', ');
        return { ...outcome, outcome: 'known-bug-elsewhere', bugCheck: `Failed at ${where}, not at the line marked "// bug:".` };
    });
}

/**
 * @param {string} expectedStatus
 * @param {string} status
 * @returns {TestOutcome['outcome']}
 */
function outcomeOf(expectedStatus, status) {
    if (status === 'skipped') {
        return 'skipped';
    }
    if (status === 'flaky') {
        return 'flaky';
    }
    if (expectedStatus === 'failed') {
        return status === 'expected' ? 'known-bug' : 'known-bug-now-passes';
    }
    return status === 'expected' ? 'passed' : 'failing';
}

/**
 * @param {string} text
 * @returns {string}
 */
function stripAnsi(text) {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\u001b\[[0-9;]*m/g, '');
}
