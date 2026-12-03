import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findProfileFile } from './profile.mjs';
import { readActiveRun, WORKSPACE_FOLDER, writeActiveRun } from './workspace.mjs';

/**
 * The open run and a way to drive its browsers: the main one and any extra browsers
 * (qa-pilot run add-browser).
 *
 * @param {string} pluginRoot
 * @param {string | true | undefined} profileFlag
 * @returns {null | {
 *   runRecord: Record<string, any>,
 *   profileFile: string,
 *   sessions: { label: string, session: string }[],
 *   cli: (session: string, ...args: string[]) => string,
 *   runCode: (session: string, code: string) => { ok: boolean, value?: any, error?: string },
 *   save: () => void,
 * }}
 */
export function openRunBrowsers(pluginRoot, profileFlag) {
    const profileFile = findProfileFile(profileFlag);
    const workspace = join(dirname(profileFile), WORKSPACE_FOLDER);
    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        return null;
    }
    const cli = (session, ...args) => {
        const result = spawnSync(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${session}`, ...args], {
            cwd: runRecord.workspace,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        });
        return `${result.stdout ?? ''}${result.stderr ?? ''}`;
    };
    return {
        runRecord,
        profileFile,
        sessions: [{ label: 'main', session: runRecord.session }, ...(runRecord.extraBrowsers ?? []).map(({ label, session }) => ({ label, session }))],
        cli,
        runCode: (session, code) => parseResult(cli(session, 'run-code', code)),
        save: () => {
            writeFileSync(join(runRecord.runDirectory, 'run.json'), `${JSON.stringify(runRecord, null, 2)}\n`);
            writeActiveRun(runRecord.workspace, runRecord);
        },
    };
}

/**
 * Reads a playwright-cli command's output: its "### Result" as JSON, or its "### Error".
 *
 * @param {string} output
 * @returns {{ ok: boolean, value?: any, error?: string }}
 */
export function parseResult(output) {
    if (/### Error/.test(output)) {
        return { ok: false, error: output.split('### Error')[1].trim().split('\n')[0] };
    }
    const body = /### Result\s*\n([\s\S]*?)(?:\n### |$)/.exec(output)?.[1]?.trim();
    if (body === undefined) {
        return { ok: true, value: null };
    }
    try {
        return { ok: true, value: JSON.parse(body) };
    } catch {
        return { ok: true, value: body };
    }
}

/**
 * The browsers a command acts on: the one named by --session or --browser (a label such as
 * "owner-2"), every one with --all, otherwise the main browser.
 *
 * @param {{ label: string, session: string }[]} sessions
 * @param {Record<string, string | true>} flags
 * @returns {{ label: string, session: string }[] | string} the browsers, or an error
 */
export function chooseBrowsers(sessions, flags) {
    if (flags.all === true) {
        return sessions;
    }
    const wanted = typeof flags.browser === 'string' ? flags.browser : typeof flags.session === 'string' ? flags.session : null;
    if (!wanted) {
        return sessions.slice(0, 1);
    }
    const found = sessions.filter((entry) => entry.label === wanted || entry.session === wanted);
    return found.length > 0 ? found : `No browser called ${wanted}. Open: ${sessions.map((entry) => entry.label).join(', ')}`;
}
