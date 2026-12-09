import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export const DEFAULT_PROFILE_FILE = 'qa-pilot.yml';
export const DEFAULT_LOGGED_OUT_MARKERS = ['/login', '/signin', '/sign-in', '/auth'];

/** Development overlays hidden in the test browser, so they neither cover the app's buttons nor clash with its names. */
export const DEFAULT_HIDDEN_OVERLAYS = ['[class*="herd-badge"]'];

/** Requests made by development tooling, left out of the evidence. Matched against the URL. */
export const DEFAULT_IGNORED_REQUESTS = ['/_boost/', '/@vite', '/__vite', '/@id/', '/@fs/', '/node_modules/.vite/', 'hot-update', '/_debugbar/', '/telescope/', '/__clockwork'];

/**
 * @typedef {{ url: string, default?: boolean, production?: boolean }} Environment
 * @typedef {{ url?: string, logged_out_if_url_contains?: string[], logged_in_text?: string }} SessionCheck
 * @typedef {{ description?: string, login_url?: string, check?: SessionCheck }} Role
 * @typedef {{
 *   app: string,
 *   name?: string,
 *   environments: Record<string, Environment>,
 *   forbidden_hosts?: string[],
 *   allowed_origins?: string[],
 *   roles?: Record<string, Role>,
 *   default_role?: string,
 *   viewport?: string,
 *   do_not_touch?: string[],
 *   quirks?: string[],
 *   allow_without_asking?: string[],
 *   data?: { cleanup?: 'ask' | 'always' | 'never', reset_command?: string | null },
 *   hide_selectors?: string[],
 *   hide_dev_overlays?: boolean,
 *   ignore_requests?: string[],
 *   source?: { repo?: string, base_branch?: string },
 *   server_clock?: { set?: string, reset?: string, cwd?: string },
 *   privacy?: { hide_personal_data?: boolean, selectors?: string[] },
 *   tracker?: { github?: string },
 * }} Profile
 */

export class ProfileError extends Error {}

/**
 * Reads and validates an app profile.
 *
 * @param {string | true | undefined} path the --profile flag, or undefined for ./qa-pilot.yml
 * @returns {{ profile: Profile, path: string }}
 */
export function loadProfile(path) {
    const profilePath = findProfileFile(path);
    if (!existsSync(profilePath)) {
        throw new ProfileError(`No profile at ${profilePath}. Create one with /qa-pilot:profile.`);
    }

    let profile;
    try {
        profile = parse(readFileSync(profilePath, 'utf8'));
    } catch (error) {
        throw new ProfileError(`${profilePath} is not valid YAML: ${error.message}`);
    }

    const problems = validateProfile(profile);
    if (problems.length > 0) {
        throw new ProfileError(`${profilePath} has problems:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    }

    return { profile, path: profilePath };
}

/**
 * The profile to use: the --profile flag, or else the nearest qa-pilot.yml in this folder or
 * one above it, so commands also work from inside qa/ or a run folder.
 *
 * @param {string | true | undefined} flag the --profile flag
 * @param {string} [from] the folder to start looking in
 * @returns {string} the profile's path; ./qa-pilot.yml when there is none, so errors name it
 */
export function findProfileFile(flag, from = process.cwd()) {
    if (typeof flag === 'string') {
        return resolve(flag);
    }
    let folder = resolve(from);
    while (true) {
        const candidate = join(folder, DEFAULT_PROFILE_FILE);
        if (existsSync(candidate)) {
            return candidate;
        }
        const parent = dirname(folder);
        if (parent === folder) {
            return resolve(from, DEFAULT_PROFILE_FILE);
        }
        folder = parent;
    }
}

/**
 * @param {any} profile
 * @returns {string[]} the problems found; empty when the profile is valid
 */
export function validateProfile(profile) {
    const problems = [];
    if (!profile || typeof profile !== 'object') {
        return ['the file is empty or not a mapping'];
    }

    if (typeof profile.app !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(profile.app)) {
        problems.push('app must be a short lowercase id such as "agorro" (letters, digits, dashes)');
    }

    const forbiddenHosts = profile.forbidden_hosts ?? [];
    if (!Array.isArray(forbiddenHosts) || forbiddenHosts.some((host) => typeof host !== 'string')) {
        problems.push('forbidden_hosts must be a list of host names');
    }

    const allowedOrigins = profile.allowed_origins ?? [];
    if (!Array.isArray(allowedOrigins) || allowedOrigins.some((origin) => parseUrl(origin)?.origin !== String(origin).replace(/\/$/, ''))) {
        problems.push('allowed_origins must be a list of origins such as https://login.example.com (no paths)');
    }

    const environments = profile.environments;
    if (!environments || typeof environments !== 'object' || Object.keys(environments).length === 0) {
        problems.push('environments must list at least one environment with a url');
    } else {
        const defaults = Object.entries(environments).filter(([, environment]) => environment?.default);
        if (defaults.length > 1) {
            problems.push('only one environment can be marked default');
        }
        for (const [name, environment] of Object.entries(environments)) {
            const url = parseUrl(environment?.url);
            if (!url) {
                problems.push(`environments.${name}.url must be a full http(s) URL`);
                continue;
            }
            if (environment.production) {
                problems.push(`environments.${name} is marked production; QA Pilot never tests production`);
            }
            if (Array.isArray(forbiddenHosts) && isForbiddenHost(url.hostname, forbiddenHosts)) {
                problems.push(`environments.${name}.url points at ${url.hostname}, which is in forbidden_hosts`);
            }
        }
    }

    if (profile.roles !== undefined) {
        if (!profile.roles || typeof profile.roles !== 'object') {
            problems.push('roles must be a mapping of role names');
        } else {
            for (const [name, role] of Object.entries(profile.roles)) {
                if (!/^[a-z0-9][a-z0-9-_]*$/.test(name)) {
                    problems.push(`role "${name}" must be lowercase letters, digits, dashes or underscores`);
                }
                const markers = role?.check?.logged_out_if_url_contains;
                if (markers !== undefined && (!Array.isArray(markers) || markers.some((marker) => typeof marker !== 'string'))) {
                    problems.push(`roles.${name}.check.logged_out_if_url_contains must be a list of text`);
                }
            }
        }
        if (profile.default_role !== undefined && !profile.roles?.[profile.default_role]) {
            problems.push(`default_role "${profile.default_role}" is not one of the roles`);
        }
    }

    if (profile.viewport !== undefined && !/^\d{3,4}x\d{3,4}$/.test(String(profile.viewport))) {
        problems.push('viewport must look like 1440x900');
    }

    for (const key of ['hide_selectors', 'ignore_requests']) {
        const value = profile[key];
        if (value !== undefined && value !== null && (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === ''))) {
            problems.push(`${key} must be a list of text`);
        }
    }
    if (profile.source !== undefined && profile.source !== null) {
        if (typeof profile.source !== 'object' || (profile.source.repo !== undefined && typeof profile.source.repo !== 'string')) {
            problems.push("source.repo must be the path to the app's code, e.g. ../my-app");
        }
        if (profile.source.base_branch !== undefined && typeof profile.source.base_branch !== 'string') {
            problems.push('source.base_branch must be a branch name, e.g. main');
        }
    }
    if (profile.server_clock !== undefined && profile.server_clock !== null) {
        const clock = profile.server_clock;
        if (typeof clock !== 'object' || ['set', 'reset', 'cwd'].some((key) => clock[key] !== undefined && typeof clock[key] !== 'string')) {
            problems.push('server_clock must have set and reset commands (text), and optionally cwd');
        } else if (typeof clock.set === 'string' && !clock.set.includes('{time}')) {
            problems.push('server_clock.set must contain {time}, where the date and time go');
        }
    }
    if (profile.privacy !== undefined && profile.privacy !== null) {
        const privacy = profile.privacy;
        if (typeof privacy !== 'object' || (privacy.hide_personal_data !== undefined && typeof privacy.hide_personal_data !== 'boolean')) {
            problems.push('privacy.hide_personal_data must be true or false');
        } else if (privacy.selectors !== undefined && (!Array.isArray(privacy.selectors) || privacy.selectors.some((item) => typeof item !== 'string'))) {
            problems.push('privacy.selectors must be a list of CSS selectors');
        }
    }
    if (profile.tracker?.github !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(String(profile.tracker.github))) {
        problems.push('tracker.github must be a repository such as owner/name');
    }
    if (profile.hide_dev_overlays !== undefined && typeof profile.hide_dev_overlays !== 'boolean') {
        problems.push('hide_dev_overlays must be true or false');
    }

    return problems;
}

/**
 * @param {Profile} profile
 * @param {string | true | undefined} name the --env flag
 * @returns {{ name: string, environment: Environment }}
 */
export function resolveEnvironment(profile, name) {
    // "default" means the profile's default, unless an environment is actually called that.
    if (typeof name === 'string' && !(name === 'default' && !profile.environments.default)) {
        const environment = profile.environments[name];
        if (!environment) {
            throw new ProfileError(`Unknown environment "${name}". Known: ${Object.keys(profile.environments).join(', ')}`);
        }
        return { name, environment };
    }
    const [defaultName, defaultEnvironment] =
        Object.entries(profile.environments).find(([, environment]) => environment.default) ??
        Object.entries(profile.environments)[0];
    return { name: defaultName, environment: defaultEnvironment };
}

/**
 * @param {Profile} profile
 * @param {string | undefined} name
 * @returns {{ name: string, role: Role }}
 */
export function resolveRole(profile, name) {
    const roleName = name ?? profile.default_role ?? Object.keys(profile.roles ?? {})[0];
    if (!roleName || !profile.roles?.[roleName]) {
        const known = Object.keys(profile.roles ?? {});
        throw new ProfileError(
            known.length > 0
                ? `Unknown role "${roleName}". Known: ${known.join(', ')}`
                : 'The profile has no roles. Add one under roles: with /qa-pilot:profile.',
        );
    }
    return { name: roleName, role: profile.roles[roleName] };
}

/**
 * Resolves a path from the profile against the environment's base URL.
 *
 * @param {Environment} environment
 * @param {string | undefined} path
 * @returns {string}
 */
export function environmentUrl(environment, path) {
    return new URL(path ?? '/', environment.url).toString();
}

/**
 * The origins a test may navigate to: the environment's own, plus the profile's extra
 * allowed origins (single sign-on, payment pages).
 *
 * @param {Profile} profile
 * @param {Environment} environment
 * @returns {string[]}
 */
export function allowedOriginsFor(profile, environment) {
    const origins = [new URL(environment.url).origin, ...(profile.allowed_origins ?? []).map((origin) => new URL(origin).origin)];
    return [...new Set(origins)];
}

/**
 * The CSS selectors hidden in the test browser: development overlays (unless the profile turns
 * that off) and the profile's own hide_selectors.
 *
 * @param {Profile} profile
 * @returns {string[]}
 */
export function hiddenSelectorsFor(profile) {
    const overlays = profile.hide_dev_overlays === false ? [] : DEFAULT_HIDDEN_OVERLAYS;
    return [...new Set([...overlays, ...(profile.hide_selectors ?? [])])];
}

/**
 * What the test browser hides for privacy, or null when it shows everything.
 *
 * @param {Profile} profile
 * @returns {{ selectors: string[] } | null}
 */
export function privacyFor(profile) {
    return profile.privacy?.hide_personal_data === true ? { selectors: profile.privacy.selectors ?? [] } : null;
}

/**
 * The folder holding the app's code, from source.repo (relative to the profile's folder).
 *
 * @param {Profile | null | undefined} profile
 * @param {string} profilePath
 * @returns {string | null}
 */
export function sourceRepositoryFor(profile, profilePath) {
    const repo = profile?.source?.repo;
    return typeof repo === 'string' && repo.trim() !== '' ? resolve(dirname(profilePath), repo.replace(/^~(?=\/|$)/, homedir())) : null;
}

/**
 * Parts of URLs whose requests are development tooling, not the app.
 *
 * @param {Profile | null | undefined} profile
 * @returns {string[]}
 */
export function ignoredRequestsFor(profile) {
    return [...new Set([...DEFAULT_IGNORED_REQUESTS, ...(profile?.ignore_requests ?? [])])];
}

/**
 * @param {string} hostname
 * @param {string[]} forbiddenHosts
 * @returns {boolean}
 */
export function isForbiddenHost(hostname, forbiddenHosts) {
    const host = hostname.toLowerCase();
    return forbiddenHosts.some((forbidden) => {
        const blocked = forbidden.toLowerCase().replace(/^\*\./, '');
        return host === blocked || host.endsWith(`.${blocked}`);
    });
}

/**
 * Where QA Pilot keeps saved logins and other per-tester data. Skills pass the plugin's data
 * folder through QA_PILOT_DATA so it survives plugin updates; ~/.qa-pilot is the fallback.
 *
 * @returns {string}
 */
export function dataDirectory() {
    return process.env.QA_PILOT_DATA || join(homedir(), '.qa-pilot');
}

/**
 * @param {string} app
 * @param {string} environment
 * @param {string} role
 * @returns {string}
 */
export function sessionPath(app, environment, role) {
    return join(dataDirectory(), 'auth', app, environment, `${role}.json`);
}

/**
 * @param {unknown} value
 * @returns {URL | null}
 */
function parseUrl(value) {
    if (typeof value !== 'string') {
        return null;
    }
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch {
        return null;
    }
}
