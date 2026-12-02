import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const MINIMUM_NODE_MAJOR = 20;

/**
 * Checks everything a test run needs and, with --fix, installs what is missing.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>} the process exit code
 */
export async function run({ pluginRoot, args }) {
    const shouldFix = args.includes('--fix');
    let hasProblems = false;

    const nodeMajor = Number(process.versions.node.split('.')[0]);
    if (nodeMajor >= MINIMUM_NODE_MAJOR) {
        report(true, `Node ${process.versions.node}`);
    } else {
        report(false, `Node ${process.versions.node} is too old; install Node ${MINIMUM_NODE_MAJOR} or newer`);
        return 1;
    }

    if (!dependenciesInstalled(pluginRoot)) {
        if (!shouldFix) {
            report(false, 'Playwright packages are not installed (run: qa-pilot doctor --fix)');
            return 1;
        }
        console.log('… installing Playwright packages');
        const install = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
            cwd: pluginRoot,
            stdio: 'inherit',
        });
        if (install.status !== 0 || !dependenciesInstalled(pluginRoot)) {
            report(false, 'npm install failed; see the output above');
            return 1;
        }
    }
    report(true, 'Playwright packages installed');

    if (!chromiumInstalled(pluginRoot)) {
        if (!shouldFix) {
            report(false, 'Chromium is not installed (run: qa-pilot doctor --fix)');
            hasProblems = true;
        } else {
            console.log('… downloading Chromium (about 300 MB, one time)');
            const install = spawnSync(join(pluginRoot, 'node_modules', '.bin', 'playwright'), ['install', 'chromium'], {
                cwd: pluginRoot,
                stdio: 'inherit',
            });
            if (install.status !== 0 || !chromiumInstalled(pluginRoot)) {
                report(false, 'Chromium download failed; see the output above');
                return 1;
            }
        }
    }
    if (!hasProblems) {
        report(true, 'Chromium installed');
    }

    const cli = spawnSync(join(pluginRoot, 'bin', 'playwright-cli'), ['--version'], { encoding: 'utf8' });
    if (cli.status === 0) {
        report(true, `playwright-cli ${cli.stdout.trim()}`);
    } else {
        report(false, `playwright-cli did not start: ${(cli.stderr || cli.stdout).trim()}`);
        hasProblems = true;
    }

    console.log(hasProblems ? '\nSome checks failed.' : '\nReady to test.');
    return hasProblems ? 1 : 0;
}

/**
 * @param {string} pluginRoot
 * @returns {boolean}
 */
function dependenciesInstalled(pluginRoot) {
    return ['@playwright/cli', '@playwright/test'].every((name) =>
        existsSync(join(pluginRoot, 'node_modules', ...name.split('/'), 'package.json')),
    );
}

/**
 * @param {string} pluginRoot
 * @returns {boolean}
 */
function chromiumInstalled(pluginRoot) {
    try {
        const require = createRequire(join(pluginRoot, 'package.json'));
        const { chromium } = require('@playwright/test');
        return existsSync(chromium.executablePath());
    } catch {
        return false;
    }
}

/**
 * @param {boolean} passed
 * @param {string} message
 */
function report(passed, message) {
    console.log(`${passed ? '✓' : '✗'} ${message}`);
}
