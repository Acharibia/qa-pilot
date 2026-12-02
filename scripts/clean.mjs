import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Finds run folders that are no longer needed: runs that never got results (abandoned or
 * failed starts) and, with --older-than, any run or rerun older than that many days. The
 * open run, saved tests and plans are never touched. Lists them; --yes removes them.
 *
 * Usage: qa-pilot clean [--older-than <days>] [--yes]
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { flags } = parseArgs(args);
    const workspace = join(dirname(findProfileFile(flags.profile)), WORKSPACE_FOLDER);
    const runs = join(workspace, 'runs');
    if (!existsSync(runs)) {
        return print({ ok: true, removed: [], candidates: [], note: 'There are no runs yet.' });
    }
    const olderThanDays = flags['older-than'] === undefined ? null : Number(flags['older-than']);
    if (olderThanDays !== null && !(olderThanDays >= 0)) {
        return print({ ok: false, error: '--older-than takes a number of days, e.g. --older-than 30' });
    }

    const candidates = findCandidates({ runs, activeId: readActiveRun(workspace)?.id ?? null, olderThanDays, now: Date.now() });
    const listed = candidates.map((candidate) => ({ ...candidate, path: relative(process.cwd(), candidate.path) || candidate.path }));
    if (flags.yes !== true) {
        return print({ ok: true, candidates: listed, removed: [], note: listed.length > 0 ? 'Nothing removed yet. Run again with --yes to remove these.' : 'Nothing to clean.' });
    }
    for (const candidate of candidates) {
        rmSync(candidate.path, { recursive: true, force: true });
        rmSync(`${candidate.path}.zip`, { force: true });
    }
    return print({ ok: true, removed: listed, candidates: [] });
}

/**
 * @param {{ runs: string, activeId: string | null, olderThanDays: number | null, now: number }} options
 * @returns {{ path: string, reason: string }[]}
 */
export function findCandidates({ runs, activeId, olderThanDays, now }) {
    const candidates = [];
    for (const name of readdirSync(runs)) {
        const path = join(runs, name);
        if (name === activeId || !statSync(path).isDirectory()) {
            continue;
        }
        const ageDays = (now - statSync(path).mtimeMs) / DAY_MS;
        const isRerun = name.includes('-rerun-');
        const hasResults = existsSync(join(path, isRerun ? 'rerun.json' : 'results.json'));
        const hasParts = existsSync(join(path, 'scenarios'));
        if (!hasResults && !hasParts) {
            candidates.push({ path, reason: isRerun ? 'the rerun did not finish' : 'the run has no results (abandoned, or its browser never started)' });
        } else if (olderThanDays !== null && ageDays > olderThanDays) {
            candidates.push({ path, reason: `older than ${olderThanDays} days` });
        }
    }
    return candidates;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
