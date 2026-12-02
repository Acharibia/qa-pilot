#!/usr/bin/env node
// Scores a QA Pilot run against Club Fees' deliberate bugs.
//
//   node demo-app/score.mjs <run folder> [--json]
//
// caught:        deliberate bugs a failed scenario or finding describes
// missed:        deliberate bugs nothing describes
// false alarms:  scenarios reported as app bugs that match no deliberate bug
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {any} results a run's results.json
 * @param {any} answerKey
 * @returns {{ caught: { id: string, summary: string, by: string[] }[], missed: { id: string, summary: string }[], falseAlarms: { id: string, summary: string }[] }}
 */
export function score(results, answerKey) {
    const reports = [
        ...results.scenarios
            .filter((scenario) => scenario.status === 'failed' && scenario.classification === 'app-bug' && scenario.failure)
            .map((scenario) => ({
                label: `scenario ${scenario.id}`,
                id: scenario.id,
                summary: scenario.failure.summary,
                text: [
                    scenario.title,
                    scenario.failure.summary,
                    scenario.failure.expected,
                    scenario.failure.actual,
                    ...scenario.failure.stepsToReproduce,
                    ...scenario.failure.evidence.console,
                    ...scenario.failure.evidence.network.map((entry) => `${entry.method} ${entry.url} ${entry.status} ${entry.excerpt ?? ''}`),
                ].join('\n'),
                isScenario: true,
            })),
        ...results.otherFindings.map((finding, index) => ({
            label: `finding ${index + 1}`,
            id: null,
            summary: finding.detail,
            text: `${finding.kind}\n${finding.page ?? ''}\n${finding.detail}`,
            isScenario: false,
        })),
    ];

    const matchesBug = (report, bug) => bug.match.some((group) => group.every((pattern) => new RegExp(pattern, 'i').test(report.text)));

    const caught = [];
    const missed = [];
    for (const bug of answerKey.bugs) {
        const by = reports.filter((report) => matchesBug(report, bug)).map((report) => report.label);
        if (by.length > 0) {
            caught.push({ id: bug.id, summary: bug.summary, by });
        } else {
            missed.push({ id: bug.id, summary: bug.summary });
        }
    }
    const falseAlarms = reports
        .filter((report) => report.isScenario && !answerKey.bugs.some((bug) => matchesBug(report, bug)))
        .map((report) => ({ id: report.id, summary: report.summary }));

    return { caught, missed, falseAlarms };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const [runFolder, ...flags] = process.argv.slice(2);
    if (!runFolder) {
        console.error('Usage: node demo-app/score.mjs <run folder> [--json]');
        process.exit(2);
    }
    const results = JSON.parse(readFileSync(join(runFolder, 'results.json'), 'utf8'));
    const answerKey = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'answer-key.json'), 'utf8'));
    const outcome = score(results, answerKey);

    if (flags.includes('--json')) {
        console.log(JSON.stringify(outcome, null, 2));
    } else {
        const total = answerKey.bugs.length;
        console.log(`Caught ${outcome.caught.length} of ${total} deliberate bugs, ${outcome.falseAlarms.length} false alarm(s).\n`);
        for (const bug of outcome.caught) {
            console.log(`  ✓ ${bug.id} ${bug.summary}  (${bug.by.join(', ')})`);
        }
        for (const bug of outcome.missed) {
            console.log(`  ✗ ${bug.id} ${bug.summary}`);
        }
        for (const alarm of outcome.falseAlarms) {
            console.log(`  ! false alarm, scenario ${alarm.id}: ${alarm.summary}`);
        }
    }
}
