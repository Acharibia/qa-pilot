import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { bugMarkdown } from './lib/bug-report.mjs';
import { DEFAULT_PROFILE_FILE } from './lib/profile.mjs';
import { renderReport } from './lib/report-html.mjs';
import { loadResults } from './lib/results.mjs';
import { slugify, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * Checks a run's results.json and turns it into report.html plus one Markdown write-up per
 * app bug or open question in bugs/.
 *
 * Usage:
 *   qa-pilot report [--run qa/runs/<id>]   default: the newest run
 *   qa-pilot report --check [--run …]      only check results.json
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
            writeFileSync(file, bugMarkdown(results, scenario));
            bugs.push(displayPath(file));
        }
    }

    return print({ ok: true, report: displayPath(reportFile), bugs, warnings });
}

/**
 * @param {string | true | undefined} profileFlag
 * @returns {string | null}
 */
function newestRun(profileFlag) {
    const profileFile = resolve(typeof profileFlag === 'string' ? profileFlag : DEFAULT_PROFILE_FILE);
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
