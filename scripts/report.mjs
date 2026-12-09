import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { bugMarkdown } from './lib/bug-report.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { renderReport } from './lib/report-html.mjs';
import { loadResults } from './lib/results.mjs';
import { SCENARIOS_FOLDER } from './lib/scenarios.mjs';
import { writeResults } from './results.mjs';
import { slugify, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * Checks a run's results.json and turns it into report.html plus one Markdown write-up per
 * app bug or open question in bugs/.
 *
 * Usage:
 *   qa-pilot report [--run qa/runs/<id>]   default: the newest run
 *   qa-pilot report --check [--run …]      only check results.json
 *   qa-pilot report --zip [--run …]        also pack the run folder as <run>.zip for sharing
 *
 * When the run keeps its scenarios in scenarios/ (see qa-pilot results), results.json is
 * built from them first.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { flags } = parseArgs(args);
    const runDirectory = typeof flags.run === 'string' ? resolve(flags.run) : newestRun(flags.profile);
    if (!runDirectory || !existsSync(runDirectory)) {
        return print({ ok: false, error: 'No run folder found. Pass --run qa/runs/<id>.' });
    }

    if (existsSync(join(runDirectory, SCENARIOS_FOLDER)) && existsSync(join(runDirectory, 'run.json'))) {
        const built = writeResults(runDirectory);
        if (!built.ok) {
            return print(built);
        }
    }

    const { results, problems, missingFiles } = loadResults({ pluginRoot, runDirectory });
    if (problems.length > 0) {
        return print({ ok: false, error: 'results.json needs fixing before the report can be made', problems });
    }
    const warnings = missingFiles.map((path) => `results.json points at ${path}, which doesn't exist`);
    if (flags.check === true) {
        return print({ ok: true, valid: true, warnings });
    }

    const reportFile = join(runDirectory, 'report.html');
    writeFileSync(reportFile, renderReport({ results, runDirectory }));

    const bugsFolder = join(runDirectory, 'bugs');
    rmSync(bugsFolder, { recursive: true, force: true });
    const writeUps = results.scenarios.filter(
        (scenario) =>
            scenario.status === 'failed' &&
            scenario.failure &&
            !scenario.duplicateOf &&
            (scenario.classification === 'app-bug' || scenario.classification === 'spec-unclear'),
    );
    const bugs = [];
    if (writeUps.length > 0) {
        mkdirSync(bugsFolder);
        for (const scenario of writeUps) {
            const prefix = scenario.classification === 'spec-unclear' ? 'question' : 'bug';
            const file = join(bugsFolder, `${prefix}-${scenario.id}-${slugify(scenario.failure.summary)}.md`);
            const clip = `evidence/${scenario.id}-clip.gif`;
            writeFileSync(file, bugMarkdown(results, scenario, { clip: existsSync(join(runDirectory, clip)) ? clip : null }));
            bugs.push(displayPath(file));
        }
    }

    const shared = flags.zip === true ? zipRun(runDirectory) : null;
    if (shared?.error) {
        warnings.push(shared.error);
    }

    return print({ ok: true, report: displayPath(reportFile), bugs, ...(shared?.zip ? { zip: displayPath(shared.zip) } : {}), warnings });
}

/**
 * Packs the run folder next to itself, so the report's video and trace links keep working
 * for whoever unzips it. The Playwright output kept while exploring is left out.
 *
 * @param {string} runDirectory
 * @returns {{ zip?: string, error?: string }}
 */
function zipRun(runDirectory) {
    const zip = `${runDirectory}.zip`;
    rmSync(zip, { force: true });
    const name = basename(runDirectory);
    const packed = spawnSync('zip', ['-qr', zip, name, '-x', `${name}/test-results/*`, `${name}/explore.log`], {
        cwd: dirname(runDirectory),
        encoding: 'utf8',
    });
    if (packed.error || packed.status !== 0) {
        return { error: `Could not zip the run (is the "zip" command installed?): ${packed.error?.message ?? packed.stderr}` };
    }
    return { zip };
}

/**
 * @param {string | true | undefined} profileFlag
 * @returns {string | null}
 */
function newestRun(profileFlag) {
    const profileFile = findProfileFile(profileFlag);
    const runs = join(dirname(profileFile), WORKSPACE_FOLDER, 'runs');
    if (!existsSync(runs)) {
        return null;
    }
    const newest = readdirSync(runs)
        .map((name) => join(runs, name))
        .filter((path) => statSync(path).isDirectory())
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    return newest ?? null;
}

/**
 * A path the tester can follow: relative to where they are when that's shorter, otherwise absolute.
 *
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
