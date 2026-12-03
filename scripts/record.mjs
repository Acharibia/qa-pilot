import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { environmentUrl, findProfileFile, loadProfile, ProfileError, resolveEnvironment, resolveRole, sessionPath } from './lib/profile.mjs';
import { bringBrowserToFront, checkSession, parseViewport } from './lib/session.mjs';
import { ensureWorkspace, playwrightEnvironment, runStamp, slugify } from './lib/workspace.mjs';

const DEFAULT_MINUTES = 20;

/**
 * Lets the tester show a flow instead of describing it: Playwright's recorder opens, logged in
 * as the role, on the start page, and every click and entry is written as Playwright code to
 * qa/recordings/. Claude then turns the recording into a plan with the edge cases added.
 *
 * Usage: qa-pilot record --feature "<name>" [--env name] [--role name | --no-login] [--start /path] [--timeout minutes]
 *
 * The recorder window is the tester's: it is not limited to the app's own sites, so they should
 * stay in the app. Typed passwords are replaced in the saved recording.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { flags } = parseArgs(args);
    if (typeof flags.feature !== 'string' || flags.feature.trim() === '') {
        return print({ ok: false, error: 'Name the flow being recorded: --feature "Open a case"' });
    }

    let profile;
    let profilePath;
    let environmentName;
    let environment;
    let storageState = null;
    try {
        ({ profile, path: profilePath } = loadProfile(findProfileFile(flags.profile)));
        ({ name: environmentName, environment } = resolveEnvironment(profile, flags.env));
        if (flags['no-login'] !== true && Object.keys(profile.roles ?? {}).length > 0) {
            const { name, role } = resolveRole(profile, typeof flags.role === 'string' ? flags.role : undefined);
            storageState = sessionPath(profile.app, environmentName, name);
            const session = await checkSession({ pluginRoot, sessionFile: storageState, environment, role, viewport: profile.viewport });
            if (session.status !== 'valid') {
                return print({
                    ok: false,
                    error: `The saved login for "${name}" on ${environmentName} is ${session.status}. Save a fresh one with: qa-pilot login ${name} --env ${environmentName}`,
                });
            }
        }
    } catch (error) {
        if (error instanceof ProfileError) {
            return print({ ok: false, error: error.message });
        }
        throw error;
    }

    const workspace = ensureWorkspace({ pluginRoot, profilePath });
    const folder = join(workspace, 'recordings');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${slugify(flags.feature)}-${runStamp(new Date())}.spec.ts`);
    const { width, height } = parseViewport(profile.viewport);
    const startUrl = environmentUrl(environment, typeof flags.start === 'string' ? flags.start : '/');

    const codegenArgs = ['codegen', startUrl, '--target=playwright-test', `--output=${file}`, `--viewport-size=${width},${height}`];
    if (storageState) {
        codegenArgs.push(`--load-storage=${storageState}`);
    }
    const minutes = Number(flags.timeout) > 0 ? Number(flags.timeout) : DEFAULT_MINUTES;
    const endedBy = await runRecorder(join(workspace, 'node_modules', '.bin', 'playwright'), codegenArgs, workspace, minutes);

    if (!existsSync(file) || readFileSync(file, 'utf8').trim() === '') {
        return print({ ok: false, error: 'Nothing was recorded. Run it again and click through the flow before closing the window.', endedBy });
    }
    const cleaned = cleanRecording(readFileSync(file, 'utf8'));
    writeFileSync(file, cleaned.text);

    return print({
        ok: true,
        recording: relative(process.cwd(), file) || file,
        endedBy,
        actions: cleaned.actions,
        redacted: cleaned.redacted,
    });
}

/**
 * Removes what a recording must not keep: the saved login's path (codegen writes it into
 * test.use) and anything typed into a password field.
 *
 * @param {string} text
 * @returns {{ text: string, actions: number, redacted: number }}
 */
export function cleanRecording(text) {
    let redacted = 0;
    const lines = text
        .split('\n')
        .filter((line) => !/storageState\s*:/.test(line))
        .map((line) => {
            if (/password|passcode|secret|\bpin\b|one-time|otp/i.test(line) && /\.(fill|type|pressSequentially)\(/.test(line)) {
                redacted += 1;
                return line.replace(/\.(fill|type|pressSequentially)\((['"`])(?:\\.|(?!\2).)*\2\)/, ".$1('[redacted]')");
            }
            return line;
        });
    const cleanedText = lines.join('\n').replace(/test\.use\(\{\s*\}\);\n?/g, '');
    const actions = lines.filter((line) => /await page\.|await page\d*\./.test(line)).length;
    return { text: cleanedText, actions, redacted };
}

/**
 * Runs the recorder until the tester closes it, or stops it after the time allowed.
 *
 * @param {string} playwright
 * @param {string[]} args
 * @param {string} cwd
 * @param {number} minutes
 * @returns {Promise<'closed' | 'timeout'>}
 */
function runRecorder(playwright, args, cwd, minutes) {
    return new Promise((resolvePromise) => {
        const child = spawn(playwright, args, { cwd, env: playwrightEnvironment({}), stdio: 'ignore' });
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            resolvePromise('timeout');
        }, minutes * 60_000);
        timer.unref();
        setTimeout(bringBrowserToFront, 3_000).unref();
        child.on('exit', () => {
            clearTimeout(timer);
            resolvePromise('closed');
        });
    });
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
