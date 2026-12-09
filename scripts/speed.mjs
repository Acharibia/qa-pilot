import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { slowerSince, summarizeRun, THRESHOLDS } from './lib/speed.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * How fast the pages of a run loaded (from each scenario's evidence/<id>-speed.json, saved by
 * qa-pilot evidence finish), the slow ones, and the pages slower than in the last run of the
 * same feature. Writes speed.json in the run folder.
 *
 * Usage: qa-pilot speed [--run qa/runs/<id>] [--compare qa/runs/<other id>]
 *
 * Only full page loads are measured; moving between screens of a single-page app without a
 * reload isn't.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { flags } = parseArgs(args);
    const workspace = join(dirname(findProfileFile(flags.profile)), WORKSPACE_FOLDER);
    const runDirectory = typeof flags.run === 'string' ? resolve(flags.run) : (readActiveRun(workspace)?.runDirectory ?? newestRun(workspace));
    if (!runDirectory || !existsSync(runDirectory)) {
        return print({ ok: false, error: 'No run found. Pass --run qa/runs/<id>.' });
    }
    const pages = summarizeRun(runDirectory);
    if (pages.length === 0) {
        return print({ ok: false, error: 'This run has no speed figures. They are saved by qa-pilot evidence finish.' });
    }

    const earlier = typeof flags.compare === 'string' ? resolve(flags.compare) : previousRunOfFeature(runDirectory);
    const slower = earlier ? slowerSince(pages, summarizeRun(earlier)) : [];
    const result = {
        pages,
        slowPages: pages.filter((page) => page.rating !== 'good').map(({ page, rating, because }) => ({ page, rating, because })),
        comparedWith: earlier ? earlier.split('/').at(-1) : null,
        slowerSince: slower,
        thresholds: THRESHOLDS,
    };
    writeFileSync(join(runDirectory, 'speed.json'), `${JSON.stringify(result, null, 2)}\n`);
    return print({ ok: true, ...result });
}

/**
 * The most recent earlier run of the same feature that measured speed.
 *
 * @param {string} runDirectory
 * @returns {string | null}
 */
function previousRunOfFeature(runDirectory) {
    let slug;
    try {
        slug = JSON.parse(readFileSync(join(runDirectory, 'run.json'), 'utf8')).featureSlug;
    } catch {
        return null;
    }
    const runs = dirname(runDirectory);
    const name = runDirectory.split('/').at(-1);
    const candidates = readdirSync(runs)
        .filter((other) => other < name && other.endsWith(`-${slug}`))
        .sort()
        .reverse();
    return candidates.map((other) => join(runs, other)).find((other) => summarizeRun(other).length > 0) ?? null;
}

/**
 * @param {string} workspace
 * @returns {string | null}
 */
function newestRun(workspace) {
    const runs = join(workspace, 'runs');
    if (!existsSync(runs)) {
        return null;
    }
    const newest = readdirSync(runs)
        .filter((name) => !name.includes('-rerun-'))
        .sort()
        .at(-1);
    return newest ? join(runs, newest) : null;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
