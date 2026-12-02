import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { buildResults, NOTES_FILE, recordedScenarios, scenarioProgress } from './lib/scenarios.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * Keeps a run's results as it goes: each finished scenario is saved on its own as
 * scenarios/<id>.json, and the rest (what was asked, other findings, what wasn't covered,
 * created data) in notes.json. results.json is built from them, so a run that stops half way
 * keeps every scenario it finished.
 *
 * Usage:
 *   qa-pilot results status [--run qa/runs/<id>]   which planned scenarios are recorded and which are left
 *   qa-pilot results build  [--run qa/runs/<id>]   write results.json from the parts
 *
 * Without --run, the open run, or else the newest feature run.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { positional, flags } = parseArgs(args);
    const action = positional[0];
    const runDirectory = typeof flags.run === 'string' ? resolve(flags.run) : defaultRun(flags.profile);
    if (!runDirectory || !existsSync(join(runDirectory, 'run.json'))) {
        return print({ ok: false, error: 'No run found. Pass --run qa/runs/<id>.' });
    }
    const runRecord = JSON.parse(readFileSync(join(runDirectory, 'run.json'), 'utf8'));

    if (action === 'status') {
        return print({ ok: true, id: runRecord.id, ...scenarioProgress(runRecord) });
    }
    if (action === 'build') {
        const outcome = writeResults(runDirectory, runRecord);
        return print(outcome.ok ? { ok: true, results: displayPath(join(runDirectory, 'results.json')), summary: outcome.summary } : outcome);
    }
    return print({ ok: false, error: 'Use: qa-pilot results status | build [--run qa/runs/<id>]' });
}

/**
 * Builds results.json from the run's parts. Returns ok: false with the problems when a part
 * can't be read.
 *
 * @param {string} runDirectory
 * @param {Record<string, any>} [runRecord]
 * @returns {{ ok: boolean, summary?: Record<string, number>, error?: string, problems?: string[] }}
 */
export function writeResults(runDirectory, runRecord = JSON.parse(readFileSync(join(runDirectory, 'run.json'), 'utf8'))) {
    const { scenarios, problems } = recordedScenarios(runDirectory);
    let notes = {};
    const notesFile = join(runDirectory, NOTES_FILE);
    if (existsSync(notesFile)) {
        try {
            notes = JSON.parse(readFileSync(notesFile, 'utf8'));
        } catch (error) {
            problems.push(`${NOTES_FILE} is not valid JSON: ${error.message}`);
        }
    }
    if (problems.length > 0) {
        return { ok: false, error: 'Some parts of the results could not be read', problems };
    }
    const results = buildResults({ runRecord, notes, scenarios });
    writeFileSync(join(runDirectory, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
    return { ok: true, summary: results.summary };
}

/**
 * @param {string | true | undefined} profileFlag
 * @returns {string | null}
 */
function defaultRun(profileFlag) {
    const workspace = join(dirname(findProfileFile(profileFlag)), WORKSPACE_FOLDER);
    const active = readActiveRun(workspace);
    if (active) {
        return active.runDirectory;
    }
    const runs = join(workspace, 'runs');
    if (!existsSync(runs)) {
        return null;
    }
    const newest = readdirSync(runs)
        .filter((name) => !name.includes('-rerun-') && existsSync(join(runs, name, 'run.json')))
        .sort((a, b) => statSync(join(runs, a, 'run.json')).mtimeMs - statSync(join(runs, b, 'run.json')).mtimeMs)
        .at(-1);
    return newest ? join(runs, newest) : null;
}

/**
 * @param {string} path
 * @returns {string}
 */
function displayPath(path) {
    const relativePath = relative(process.cwd(), path);
    return relativePath.startsWith('..') ? path : relativePath;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
