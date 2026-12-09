import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const WORKSPACE_FOLDER = 'qa';
export const ACTIVE_RUN_FILE = '.active-run.json';

/**
 * Creates or refreshes the app's Playwright workspace next to its profile:
 * qa/playwright.config.ts and QA Pilot's files in qa/tests/ (fixtures, seed, page scripts, downloads) are rewritten
 * every time; specs, tests and runs the tester or Claude wrote are left alone.
 *
 * @param {{ pluginRoot: string, profilePath: string }} options
 * @returns {string} the workspace folder
 */
export function ensureWorkspace({ pluginRoot, profilePath }) {
    const workspace = join(dirname(profilePath), WORKSPACE_FOLDER);
    const templates = join(pluginRoot, 'templates', 'workspace');

    for (const folder of ['specs', 'tests', 'runs']) {
        mkdirSync(join(workspace, folder), { recursive: true });
    }

    copyFileSync(join(templates, 'playwright.config.ts'), join(workspace, 'playwright.config.ts'));
    copyFileSync(join(templates, 'fixtures.ts'), join(workspace, 'tests', 'fixtures.ts'));
    copyFileSync(join(templates, 'seed.spec.ts'), join(workspace, 'tests', 'seed.spec.ts'));
    copyFileSync(join(templates, 'page-scripts.cjs'), join(workspace, 'tests', 'page-scripts.cjs'));
    copyFileSync(join(templates, 'downloads.ts'), join(workspace, 'tests', 'downloads.ts'));
    for (const [template, target] of [
        ['README.md', 'README.md'],
        ['gitignore', '.gitignore'],
    ]) {
        if (!existsSync(join(workspace, target))) {
            copyFileSync(join(templates, template), join(workspace, target));
        }
    }

    // The tests import @playwright/test; point them at the copy bundled with the plugin.
    // The plugin's folder changes when it updates, so the link is refreshed every time.
    const link = join(workspace, 'node_modules');
    const target = join(pluginRoot, 'node_modules');
    if (isSymlink(link) || !existsSync(link)) {
        rmSync(link, { force: true });
        symlinkSync(target, link, 'dir');
    }

    return workspace;
}

/**
 * The environment a Playwright child process runs with. Node is told to trust the computer's
 * own certificate store too, so local HTTPS (Herd, Valet, mkcert) works for requests made
 * from tests, as it does in the browser.
 *
 * @param {Record<string, string>} variables
 * @returns {NodeJS.ProcessEnv}
 */
export function playwrightEnvironment(variables) {
    const environment = { ...process.env, ...variables };
    const nodeOptions = environment.NODE_OPTIONS ?? '';
    if (process.allowedNodeEnvironmentFlags.has('--use-system-ca') && !nodeOptions.includes('--use-system-ca')) {
        environment.NODE_OPTIONS = `${nodeOptions} --use-system-ca`.trim();
    }
    return environment;
}

/**
 * A run's saved record (run.json), by its id.
 *
 * @param {string} workspace
 * @param {string} id
 * @returns {Record<string, any> | null}
 */
export function readRun(workspace, id) {
    try {
        return JSON.parse(readFileSync(join(workspace, 'runs', id, 'run.json'), 'utf8'));
    } catch {
        return null;
    }
}

/**
 * @param {string} workspace
 * @returns {Record<string, any> | null}
 */
export function readActiveRun(workspace) {
    try {
        return JSON.parse(readFileSync(join(workspace, ACTIVE_RUN_FILE), 'utf8'));
    } catch {
        return null;
    }
}

/**
 * @param {string} workspace
 * @param {Record<string, any> | null} run
 */
export function writeActiveRun(workspace, run) {
    const file = join(workspace, ACTIVE_RUN_FILE);
    if (run === null) {
        rmSync(file, { force: true });
        return;
    }
    writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
}

/**
 * @param {string} title
 * @returns {string}
 */
export function slugify(title) {
    const maxLength = 48;
    const slug = title
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (slug.length <= maxLength) {
        return slug || 'feature';
    }
    // Cut at the last whole word that fits.
    const cut = slug.slice(0, maxLength + 1);
    const lastDash = cut.lastIndexOf('-');
    return slug.slice(0, lastDash > 0 ? lastDash : maxLength);
}

/**
 * @param {Date} date
 * @returns {string} e.g. 20261202-1430
 */
export function runStamp(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/**
 * @param {string} path
 * @returns {boolean}
 */
function isSymlink(path) {
    try {
        return lstatSync(path).isSymbolicLink();
    } catch {
        return false;
    }
}
