import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export const DEFAULT_PROFILE_FILE = 'qa-pilot.yml';
export const DEFAULT_LOGGED_OUT_MARKERS = ['/login', '/signin', '/sign-in', '/auth'];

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
    const profilePath = resolve(typeof path === 'string' ? path : DEFAULT_PROFILE_FILE);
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
