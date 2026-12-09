import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { excerpt, isIgnoredRequest, parseDuration, parseRequestList, redact, SLOW_REQUEST_MS } from './lib/network.mjs';
import { rate } from './lib/speed.mjs';
import { findProfileFile, ignoredRequestsFor, loadProfile } from './lib/profile.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/** At most this many of a scenario's requests are timed one by one. */
const MAX_TIMED_REQUESTS = 80;

/**
 * Collects a scenario's evidence in the open run.
 *
 * Usage:
 *   qa-pilot evidence start <id> [--title "<scenario name>"]
 *       start the scenario's video, with actions shown and a chapter named after it
 *   qa-pilot evidence finish <id>
 *       save its console messages, its failed and slow requests (development tooling left
 *       out, secrets and personal data redacted), how fast each page loaded, its trace, and
 *       stop the video
 *   qa-pilot evidence trace <id>
 *       only save the trace, as evidence/<id>-trace.zip
 *   qa-pilot evidence upload-check --path <url path> --file <file> [--field file] [--extra '{"name":"value"}']
 *       post a file straight to an upload address from the logged-in page, with and without
 *       the extra form fields, to tell a server problem from a problem in how the page sends it
 *
 * Run finish before qa-pilot run reset, which starts the next scenario's trace in the same place.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const [action, scenarioId] = positional;
    const profileFile = findProfileFile(flags.profile);
    const workspace = join(dirname(profileFile), WORKSPACE_FOLDER);

    const runRecord = readActiveRun(workspace);
    if (!runRecord) {
        return print({ ok: false, error: 'No run is open. Start one with qa-pilot run start, or reopen one with qa-pilot run resume.' });
    }
    const cli = (...cliArgs) => {
        const result = spawnSync(join(pluginRoot, 'bin', 'playwright-cli'), [`-s=${runRecord.session}`, ...cliArgs], {
            cwd: runRecord.workspace,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        });
        return `${result.stdout ?? ''}${result.stderr ?? ''}`;
    };

    if (action === 'upload-check') {
        return print(uploadCheck({ cli, flags }));
    }
    if (!['start', 'finish', 'trace'].includes(action) || !/^\d+\.\d+$/.test(scenarioId ?? '')) {
        return print({ ok: false, error: 'Use: qa-pilot evidence start | finish | trace <scenario-id>, e.g. qa-pilot evidence finish 1.2' });
    }

    if (action === 'start') {
        return print(startScenario({ cli, runRecord, scenarioId, title: typeof flags.title === 'string' ? flags.title : '' }));
    }
    if (action === 'trace') {
        return print(saveTrace(runRecord, scenarioId));
    }

    let profile = null;
    try {
        ({ profile } = loadProfile(profileFile));
    } catch {
        // The run already knows its app; without the profile only the default tooling is left out.
    }
    return print(finishScenario({ cli, runRecord, scenarioId, ignored: ignoredRequestsFor(profile) }));
}

/**
 * @param {{ cli: (...args: string[]) => string, runRecord: Record<string, any>, scenarioId: string, title: string }} options
 */
function startScenario({ cli, runRecord, scenarioId, title }) {
    const video = `evidence/${scenarioId}.webm`;
    const outputs = [
        cli('video-start', join(runRecord.runDirectory, video)),
        cli('video-show-actions'),
        cli('video-chapter', `${scenarioId} ${title}`.trim()),
    ];
    const errors = outputs.filter((output) => /### Error/.test(output)).map(firstErrorLine);
    if (errors.length > 0) {
        return { ok: false, error: `Could not start recording: ${errors.join('; ')}` };
    }
    return { ok: true, video };
}

/**
 * @param {{ cli: (...args: string[]) => string, runRecord: Record<string, any>, scenarioId: string, ignored: string[] }} options
 */
function finishScenario({ cli, runRecord, scenarioId, ignored }) {
    const evidence = join(runRecord.runDirectory, 'evidence');
    const origin = new URL(runRecord.baseUrl).origin;
    const shortUrl = (url) => redact(url.startsWith(origin) ? url.slice(origin.length) || '/' : url);

    const consoleOutput = cli('console', 'warning', '--all');
    writeFileSync(join(evidence, `${scenarioId}-console.txt`), redact(consoleOutput));
    const consoleErrors = consoleOutput
        .split('\n')
        .filter((line) => /^\s*(?:-\s*)?\[error\]/i.test(line))
        .map((line) => redact(line.replace(/^\s*(?:-\s*)?\[error\]\s*/i, '').trim()))
        .slice(0, 10);

    const requests = parseRequestList(cli('requests', '--all')).filter((request) => !isIgnoredRequest(request.url, ignored));
    const failedRequests = [];
    const slowRequests = [];
    for (const request of requests.slice(-MAX_TIMED_REQUESTS)) {
        const isFailed = request.status === null || request.status >= 400;
        const durationMs = parseDuration(cli('request', String(request.n)));
        const isSlow = durationMs !== null && durationMs > SLOW_REQUEST_MS;
        if (!isFailed && !isSlow) {
            continue;
        }
        const entry = {
            method: request.method,
            url: shortUrl(request.url),
            status: request.status,
            durationMs,
            excerpt: isFailed ? excerpt(resultOf(cli('response-body', String(request.n)))) : null,
        };
        (isFailed ? failedRequests : slowRequests).push(entry);
    }

    const lines = [`Scenario ${scenarioId}: ${requests.length} request(s) to the app; development tooling left out; secrets and personal data redacted.`, ''];
    lines.push(failedRequests.length > 0 ? 'Failed (400 or more, or no response):' : 'No failed requests.');
    lines.push(...failedRequests.map(describeRequest));
    lines.push('', slowRequests.length > 0 ? `Slow (over ${SLOW_REQUEST_MS / 1000} seconds):` : 'No slow requests.');
    lines.push(...slowRequests.map(describeRequest));
    writeFileSync(join(evidence, `${scenarioId}-network.txt`), `${lines.join('\n')}\n`);

    const speedOutput = resultOf(cli('run-code', 'async page => page.evaluate(() => (window.__qaPilotSpeedAll ? window.__qaPilotSpeedAll() : []))'));
    let pageLoads = [];
    try {
        pageLoads = JSON.parse(speedOutput);
    } catch {
        // The page had no speed figures (it may have been closed).
    }
    writeFileSync(join(evidence, `${scenarioId}-speed.json`), `${JSON.stringify(pageLoads, null, 2)}\n`);
    const slowPages = pageLoads
        .map((load) => ({ path: load.path, ...rate(load) }))
        .filter((load) => load.rating !== 'good')
        .map(({ path, rating, because }) => ({ path: redact(path), rating, because }));

    const trace = saveTrace(runRecord, scenarioId);
    const stopped = cli('video-stop');
    const video = `evidence/${scenarioId}.webm`;

    return {
        ok: true,
        console: `evidence/${scenarioId}-console.txt`,
        consoleErrors,
        network: `evidence/${scenarioId}-network.txt`,
        failedRequests,
        slowRequests,
        speed: `evidence/${scenarioId}-speed.json`,
        pagesMeasured: pageLoads.length,
        slowPages,
        trace: trace.ok ? trace.trace : null,
        video: existsSync(join(runRecord.runDirectory, video)) ? video : null,
        ...(trace.ok ? {} : { traceError: trace.error }),
        ...(/### Error/.test(stopped) ? { videoError: firstErrorLine(stopped) } : {}),
    };
}

/**
 * The body of a playwright-cli result, without its "### Ran Playwright code" and "### Paused" parts.
 *
 * @param {string} output
 * @returns {string}
 */
function resultOf(output) {
    const body = /### Result\s*\n([\s\S]*?)(?:\n### |$)/.exec(output)?.[1] ?? output;
    return body.trim();
}

/**
 * @param {string} output
 * @returns {string}
 */
function firstErrorLine(output) {
    return output.split('### Error')[1]?.trim().split('\n')[0] ?? output.trim().split('\n')[0];
}

/**
 * @param {{ method: string, url: string, status: number | null, durationMs: number | null, excerpt: string | null }} entry
 * @returns {string}
 */
function describeRequest(entry) {
    return (
        `  ${entry.method} ${entry.url} → ${entry.status ?? 'no response'}` +
        (entry.durationMs !== null ? ` (${entry.durationMs} ms)` : '') +
        (entry.excerpt ? `\n    ${entry.excerpt}` : '')
    );
}

/**
 * @param {Record<string, any>} runRecord
 * @param {string} scenarioId
 * @returns {{ ok: boolean, trace?: string, error?: string }}
 */
function saveTrace(runRecord, scenarioId) {
    const latest = latestTrace(join(runRecord.runDirectory, 'test-results'));
    if (!latest) {
        return { ok: false, error: 'No trace found for this scenario yet. Save it before running qa-pilot run reset.' };
    }
    const target = join(runRecord.runDirectory, 'evidence', `${scenarioId}-trace.zip`);
    const error = packageTrace(latest.folder, latest.name, target);
    return error ? { ok: false, error } : { ok: true, trace: `evidence/${scenarioId}-trace.zip` };
}

/**
 * Posts a file to an upload address from inside the logged-in page, once with only the file
 * and, when extra fields are given, once more with them first (as some upload widgets send
 * them). The page's own cookies and CSRF token go with it, read inside the page and never printed.
 *
 * @param {{ cli: (...args: string[]) => string, flags: Record<string, string | true> }} options
 */
function uploadCheck({ cli, flags }) {
    if (typeof flags.path !== 'string' || typeof flags.file !== 'string') {
        return { ok: false, error: 'Use: qa-pilot evidence upload-check --path /uploads --file <file> [--field file] [--extra \'{"file":"{}"}\']' };
    }
    if (!existsSync(flags.file)) {
        return { ok: false, error: `No file at ${flags.file}` };
    }
    const bytes = readFileSync(flags.file);
    if (bytes.length > 512 * 1024) {
        return { ok: false, error: 'Use a file under 512 KB for this check.' };
    }
    let extra = {};
    if (typeof flags.extra === 'string') {
        try {
            extra = JSON.parse(flags.extra);
        } catch {
            return { ok: false, error: '--extra must be JSON, e.g. \'{"file":"{}"}\'' };
        }
    }
    const request = {
        path: flags.path,
        field: typeof flags.field === 'string' ? flags.field : 'file',
        name: flags.file.split('/').at(-1),
        type: typeof flags.type === 'string' ? flags.type : mimeTypeOf(flags.file),
        base64: bytes.toString('base64'),
        extra,
    };
    const code = `async page => page.evaluate(async (request) => {
        const cookie = (name) => decodeURIComponent((document.cookie.split('; ').find((part) => part.startsWith(name + '=')) ?? '').split('=').slice(1).join('='));
        const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
        if (cookie('XSRF-TOKEN')) { headers['X-XSRF-TOKEN'] = cookie('XSRF-TOKEN'); }
        const meta = document.querySelector('meta[name="csrf-token"]');
        if (meta) { headers['X-CSRF-TOKEN'] = meta.getAttribute('content'); }
        const file = new File([Uint8Array.from(atob(request.base64), (c) => c.charCodeAt(0))], request.name, { type: request.type });
        const send = async (withExtra) => {
            const form = new FormData();
            if (withExtra) { for (const [name, value] of Object.entries(request.extra)) { form.append(name, value); } }
            form.append(request.field, file);
            const response = await fetch(request.path, { method: 'POST', body: form, headers, credentials: 'same-origin' });
            return { status: response.status, body: (await response.text()).slice(0, 600) };
        };
        const results = { fileOnly: await send(false) };
        if (Object.keys(request.extra).length > 0) { results.withExtraFields = await send(true); }
        return results;
    }, ${JSON.stringify(request)})`;
    const output = cli('run-code', code);
    if (/### Error/.test(output)) {
        return { ok: false, error: `The check didn't run: ${firstErrorLine(output)}` };
    }
    let results;
    try {
        results = JSON.parse(resultOf(output));
    } catch {
        return { ok: false, error: `Unexpected output: ${resultOf(output).slice(0, 300)}` };
    }
    const describe = (result) => (result ? { status: result.status, response: excerpt(result.body) } : null);
    const fileOnly = describe(results.fileOnly);
    const withExtraFields = describe(results.withExtraFields);
    let finding;
    if (withExtraFields && fileOnly.status < 400 && withExtraFields.status >= 400) {
        finding = `The server accepts the file on its own but refuses it with the extra fields (${Object.keys(extra).join(', ')}): the problem is in what the page sends alongside the file.`;
    } else if (fileOnly.status >= 400) {
        finding = 'The server refuses the file even on its own: the problem is on the server (its rules, limits or the environment), or in the file itself.';
    } else {
        finding = 'The server accepts the file. If the page still fails, compare the request the page makes with this one.';
    }
    return { ok: true, fileOnly, withExtraFields, finding, note: 'This uploaded a temporary file to the app.' };
}

/**
 * @param {string} file
 * @returns {string}
 */
function mimeTypeOf(file) {
    const extension = file.split('.').at(-1)?.toLowerCase() ?? '';
    const types = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', txt: 'text/plain', csv: 'text/csv' };
    return types[extension] ?? 'application/octet-stream';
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
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
