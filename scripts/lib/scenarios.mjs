import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where each finished scenario's record is kept while a run is going. */
export const SCENARIOS_FOLDER = 'scenarios';

/** The run's other notes: what was asked, other findings, what wasn't covered, created data. */
export const NOTES_FILE = 'notes.json';

/**
 * The scenario ids a plan lists, in order, from its "#### 1.2. name" headings.
 *
 * @param {string} planFile
 * @returns {{ id: string, title: string }[]}
 */
export function planScenarios(planFile) {
    if (!existsSync(planFile)) {
        return [];
    }
    return [...readFileSync(planFile, 'utf8').matchAll(/^####\s+(\d+\.\d+)\.?\s+(.+?)\s*$/gm)].map((match) => ({ id: match[1], title: match[2] }));
}

/**
 * The scenarios recorded so far in a run's scenarios/ folder.
 *
 * @param {string} runDirectory
 * @returns {{ scenarios: any[], problems: string[] }}
 */
export function recordedScenarios(runDirectory) {
    const folder = join(runDirectory, SCENARIOS_FOLDER);
    if (!existsSync(folder)) {
        return { scenarios: [], problems: [] };
    }
    const scenarios = [];
    const problems = [];
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.json')).sort(compareFileIds)) {
        try {
            scenarios.push(JSON.parse(readFileSync(join(folder, name), 'utf8')));
        } catch (error) {
            problems.push(`${SCENARIOS_FOLDER}/${name} is not valid JSON: ${error.message}`);
        }
    }
    return { scenarios, problems };
}

/**
 * Which of the plan's scenarios are recorded and which are left, for resuming a run.
 *
 * @param {Record<string, any>} runRecord
 * @returns {{ plan: string, done: string[], remaining: string[] }}
 */
export function scenarioProgress(runRecord) {
    const planFile = join(runRecord.workspace, 'specs', `${runRecord.featureSlug}.plan.md`);
    const done = recordedScenarios(runRecord.runDirectory).scenarios.map((scenario) => scenario.id);
    const remaining = planScenarios(planFile)
        .map((scenario) => scenario.id)
        .filter((id) => !done.includes(id));
    return { plan: `qa/specs/${runRecord.featureSlug}.plan.md`, done, remaining };
}

/**
 * Builds results.json from the run's record, its notes and its scenario files, counting the
 * summary so it always agrees with the scenarios.
 *
 * @param {{ runRecord: Record<string, any>, notes: Record<string, any>, scenarios: any[], finishedAt?: string }} parts
 * @returns {Record<string, any>}
 */
export function buildResults({ runRecord, notes, scenarios, finishedAt }) {
    const sorted = [...scenarios].sort((a, b) => compareIds(a.id, b.id));
    const summary = { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    for (const scenario of sorted) {
        if (scenario.status in summary) {
            summary[scenario.status] += 1;
        }
    }
    return {
        version: 1,
        run: {
            id: runRecord.id,
            feature: runRecord.feature,
            app: runRecord.app,
            appName: runRecord.appName,
            environment: runRecord.environment,
            baseUrl: runRecord.baseUrl,
            role: runRecord.role ?? null,
            startedAt: runRecord.startedAt,
            finishedAt: finishedAt ?? runRecord.stoppedAt ?? new Date().toISOString(),
        },
        input: notes.input ?? { description: '', acceptanceCriteria: [], depth: 'full' },
        plan: notes.plan ?? `../../specs/${runRecord.featureSlug}.plan.md`,
        summary,
        scenarios: sorted,
        otherFindings: notes.otherFindings ?? [],
        notCovered: notes.notCovered ?? [],
        createdData: notes.createdData ?? [],
    };
}

/**
 * Orders "1.10" after "1.9".
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareIds(a, b) {
    const [groupA, numberA] = String(a).split('.').map(Number);
    const [groupB, numberB] = String(b).split('.').map(Number);
    return groupA - groupB || numberA - numberB;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareFileIds(a, b) {
    return compareIds(a.replace(/\.json$/, ''), b.replace(/\.json$/, ''));
}
