import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { DEFAULT_PROFILE_FILE } from './lib/profile.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * Saves evidence into the open run.
 *
 * Usage: qa-pilot evidence trace <scenario-id>
 *   Packages the current scenario's trace as evidence/<scenario-id>-trace.zip, which opens
 *   with: npx playwright show-trace <file>. Each scenario is one run of the seed test, traced
 *   from start to finish (see the workspace's playwright.config.ts). Run it before
 *   qa-pilot run reset, which starts the next scenario's trace in the same place.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { positional, flags } = parseArgs(args);
    const [kind, scenarioId] = positional;
    const profileFile = resolve(typeof flags.profile === 'string' ? flags.profile : DEFAULT_PROFILE_FILE);
    const workspace = join(dirname(profileFile), WORKSPACE_FOLDER);

    if (kind !== 'trace' || !/^\d+\.\d+$/.test(scenarioId ?? '')) {
        return print({ ok: false, error: 'Use: qa-pilot evidence trace <scenario-id>, e.g. qa-pilot evidence trace 1.2' });
    }
    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        return print({ ok: false, error: 'No run is open.' });
    }

    const latest = latestTrace(join(runRecord.runDirectory, 'test-results'));
    if (!latest) {
        return print({ ok: false, error: 'No trace found for this scenario yet. Save it before running qa-pilot run reset.' });
    }

    const target = join(runRecord.runDirectory, 'evidence', `${scenarioId}-trace.zip`);
    const error = packageTrace(latest.folder, latest.name, target);
    if (error) {
        return print({ ok: false, error });
    }
    return print({ ok: true, trace: `evidence/${scenarioId}-trace.zip` });
}

/**
 * Finds the newest trace Playwright Test is writing for the open browser. Playwright keeps
 * it, unzipped, under <output>/.playwright-artifacts-<worker>/traces/. Recording chunks
 * from playwright-cli's own tracing commands are skipped.
 *
 * @param {string} outputFolder
 * @returns {{ folder: string, name: string } | null}
 */
export function latestTrace(outputFolder) {
    if (!existsSync(outputFolder)) {
        return null;
    }
    const candidates = readdirSync(outputFolder)
        .filter((name) => name.startsWith('.playwright-artifacts-'))
        .map((name) => join(outputFolder, name, 'traces'))
        .filter((folder) => existsSync(folder))
        .flatMap((folder) =>
            readdirSync(folder)
                .filter((name) => name.endsWith('.trace') && !name.includes('-recording'))
                .map((name) => ({ folder, name: name.replace(/\.trace$/, ''), modified: statSync(join(folder, name)).mtimeMs })),
        )
        .sort((a, b) => b.modified - a.modified);
    return candidates[0] ? { folder: candidates[0].folder, name: candidates[0].name } : null;
}

/**
 * Builds a zip laid out the way Playwright's trace viewer expects: trace.trace,
 * trace.network, trace.stacks and resources/.
 *
 * @param {string} tracesFolder
 * @param {string} name the trace's file name without extension
 * @param {string} target the zip to write
 * @returns {string | null} an error message, or null on success
 */
export function packageTrace(tracesFolder, name, target) {
    const staging = mkdtempSync(join(tmpdir(), 'qa-pilot-trace-'));
    try {
        for (const extension of ['trace', 'network', 'stacks']) {
            const source = join(tracesFolder, `${name}.${extension}`);
            if (existsSync(source)) {
                copyFileSync(source, join(staging, `trace.${extension}`));
            }
        }
        if (existsSync(join(tracesFolder, 'resources'))) {
            cpSync(join(tracesFolder, 'resources'), join(staging, 'resources'), { recursive: true });
        }
        rmSync(target, { force: true });
        const zip = spawnSync('zip', ['-qr', target, '.'], { cwd: staging, encoding: 'utf8' });
        if (zip.error || zip.status !== 0) {
            return `Could not create the trace zip (is the "zip" command installed?): ${zip.error?.message ?? zip.stderr}`;
        }
        return null;
    } finally {
        rmSync(staging, { recursive: true, force: true });
    }
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
}
