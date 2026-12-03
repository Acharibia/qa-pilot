import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { KIND_ADVICE, kindOf, parseNameStatus, relatedFeatures, routeHints } from './lib/changes.mjs';
import { findProfileFile, loadProfile, ProfileError, sourceRepositoryFor } from './lib/profile.mjs';
import { WORKSPACE_FOLDER } from './lib/workspace.mjs';

/**
 * Says what a code change touched, so a test can focus on it: the changed files by kind, the
 * URLs the change seems to define, and the saved QA Pilot tests worth rerunning.
 *
 * Usage:
 *   qa-pilot changes [--repo <path>] [--base <branch>]   the current branch and uncommitted work, against its base
 *   qa-pilot changes --pr <number> [--repo <path>]       a GitHub pull request (needs the gh command)
 *
 * The repository is --repo, or source.repo in qa-pilot.yml. It only reads the repository.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { flags } = parseArgs(args);
    const profileFile = findProfileFile(flags.profile);
    let profile = null;
    try {
        ({ profile } = loadProfile(profileFile));
    } catch (error) {
        if (!(error instanceof ProfileError) || typeof flags.repo !== 'string') {
            return print({ ok: false, error: error.message });
        }
    }

    const repo = typeof flags.repo === 'string' ? flags.repo : sourceRepositoryFor(profile, profileFile);
    if (!repo) {
        return print({ ok: false, error: "Say where the app's code is: --repo <path>, or source.repo in qa-pilot.yml." });
    }
    const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (git('rev-parse', '--is-inside-work-tree').stdout.trim() !== 'true') {
        return print({ ok: false, error: `${repo} is not a git repository.` });
    }

    let files;
    let routePatch;
    let scope;
    if (flags.pr !== undefined) {
        const gh = (...ghArgs) => spawnSync('gh', ghArgs, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const view = gh('pr', 'view', String(flags.pr), '--json', 'number,title,url,baseRefName,headRefName,files');
        if (view.error || view.status !== 0) {
            return print({ ok: false, error: `Could not read pull request ${flags.pr} with gh: ${(view.stderr || view.error?.message || '').trim()}` });
        }
        const pullRequest = JSON.parse(view.stdout);
        files = pullRequest.files.map((file) => ({ path: file.path, status: 'changed' }));
        routePatch = gh('pr', 'diff', String(flags.pr)).stdout ?? '';
        scope = {
            pullRequest: { number: pullRequest.number, title: pullRequest.title, url: pullRequest.url, base: pullRequest.baseRefName, head: pullRequest.headRefName },
            readDiff: `gh pr diff ${pullRequest.number}`,
        };
    } else {
        const base = typeof flags.base === 'string' ? flags.base : (profile?.source?.base_branch ?? defaultBranch(git));
        const mergeBase = git('merge-base', base, 'HEAD').stdout.trim();
        if (!mergeBase) {
            return print({ ok: false, error: `Could not find where this branch left ${base}. Pass --base <branch>.` });
        }
        files = parseNameStatus(git('diff', '--name-status', '-M', mergeBase).stdout);
        const untracked = git('ls-files', '--others', '--exclude-standard').stdout.split('\n').filter(Boolean);
        files.push(...untracked.map((path) => ({ path, status: 'added' })));
        const routeFiles = files.filter((file) => kindOf(file.path) === 'routes' && file.status !== 'deleted').map((file) => file.path);
        routePatch = routeFiles.length > 0 ? git('diff', '-U0', mergeBase, '--', ...routeFiles).stdout : '';
        for (const path of untracked.filter((file) => routeFiles.includes(file))) {
            routePatch += readFileSync(join(repo, path), 'utf8')
                .split('\n')
                .map((line) => `+${line}`)
                .join('\n');
        }
        scope = {
            branch: git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(),
            base,
            mergeBase: mergeBase.slice(0, 12),
            includesUncommitted: git('status', '--porcelain').stdout.trim() !== '',
            readDiff: `git -C ${repo} diff ${mergeBase.slice(0, 12)}`,
        };
    }

    const withKinds = files.map((file) => ({ ...file, kind: kindOf(file.path) }));
    const kinds = Object.keys(KIND_ADVICE)
        .map((kind) => ({ kind, files: withKinds.filter((file) => file.kind === kind).length, advice: KIND_ADVICE[kind] }))
        .filter((entry) => entry.files > 0);
    const hints = routeHints(routePatch);

    return print({
        ok: true,
        repo,
        ...scope,
        totalFiles: withKinds.length,
        kinds,
        files: withKinds,
        routeHints: hints,
        relatedSavedTests: relatedFeatures(savedFeatures(join(dirname(profileFile), WORKSPACE_FOLDER)), hints),
    });
}

/**
 * @param {(...args: string[]) => import('node:child_process').SpawnSyncReturns<string>} git
 * @returns {string}
 */
function defaultBranch(git) {
    const remoteHead = git('rev-parse', '--abbrev-ref', 'origin/HEAD').stdout.trim();
    if (remoteHead && remoteHead !== 'origin/HEAD') {
        return remoteHead;
    }
    return ['main', 'master'].find((branch) => git('rev-parse', '--verify', '--quiet', branch).status === 0) ?? 'main';
}

/**
 * @param {string} workspace
 * @returns {{ feature: string, startPath?: string }[]}
 */
function savedFeatures(workspace) {
    const tests = join(workspace, 'tests');
    if (!existsSync(tests)) {
        return [];
    }
    return readdirSync(tests, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(tests, entry.name, 'qa-pilot.json')))
        .map((entry) => {
            try {
                return { feature: entry.name, startPath: JSON.parse(readFileSync(join(tests, entry.name, 'qa-pilot.json'), 'utf8')).startPath };
            } catch {
                return { feature: entry.name };
            }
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
