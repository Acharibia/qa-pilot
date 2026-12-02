/**
 * @typedef {{
 *   file: string,
 *   title: string,
 *   describe: string[],
 *   expectedStatus: 'passed' | 'failed' | 'skipped' | 'timedOut' | 'interrupted',
 *   status: 'expected' | 'unexpected' | 'flaky' | 'skipped',
 *   outcome: 'passed' | 'failing' | 'flaky' | 'known-bug' | 'known-bug-now-passes' | 'skipped',
 *   attempts: string[],
 *   error: string | null,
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
                outcomes.push({
                    file: spec.file,
                    title: spec.title,
                    describe: titles,
                    expectedStatus: test.expectedStatus,
                    status: test.status,
                    outcome: outcomeOf(test.expectedStatus, test.status),
                    attempts,
                    error: firstError ? stripAnsi(firstError.message ?? String(firstError)).split('\n').slice(0, 6).join('\n') : null,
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
            merged.set(key, { ...outcome, attempts: [...outcome.attempts] });
            continue;
        }
        existing.attempts.push(...outcome.attempts);
        existing.error ??= outcome.error;
        if (existing.outcome !== outcome.outcome) {
            existing.outcome = 'flaky';
            existing.status = 'flaky';
        }
    }
    return [...merged.values()];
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
