/**
 * Turning a code change into a testing scope: what kind of file each changed file is, which
 * URLs the change seems to touch, and which saved QA Pilot tests cover those pages.
 */

/**
 * Kinds of file, checked in order; the first match wins. The patterns cover common layouts
 * (Laravel, Rails, Django, Next.js, Express and similar) without knowing the framework.
 *
 * @type {[string, RegExp][]}
 */
export const FILE_KINDS = [
    ['tests', /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright)\/|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$|Test\.php$/i],
    ['routes', /(^|\/)routes?\/|(^|\/)router[^/]*$|(^|\/)urls\.py$|\.routes?\.[a-z]+$|(^|\/)app\/.*\/(page|route|layout)\.[jt]sx?$/i],
    ['permissions', /polic(y|ies)|(^|\/)guards?\/|permission|abilit(y|ies)|(^|\/)gates?\/|middleware|authori[sz]/i],
    ['validation', /(^|\/)requests?\/|validat|(^|\/)rules?\/|(^|\/)schemas?\/|\.schema\.[a-z]+$|forms?\.py$/i],
    ['screens', /(^|\/)(pages|views|screens|templates|components|layouts|partials)\/|\.(tsx|jsx|vue|svelte|astro|erb|haml|html)$|\.blade\.php$/i],
    ['server', /(^|\/)(controllers?|handlers?|actions?|services?|api|queries|jobs|listeners|events|notifications|mail|serializers?|transformers?|data-?tables?)\/|(^|\/)Http\/Resources\/|(^|\/)app\/Data\//i],
    ['data', /(^|\/)(models?|migrations?|entities|database|seeders?|factories|db|enums?|types)\//i],
    ['styles', /\.(css|scss|sass|less)$/i],
    ['config', /(^|\/)config\/|(^|\/)\.env|(^|\/)(package|composer)\.json$|lock(file)?$|\.lock$|\.ya?ml$|\.toml$/i],
];

/** What each kind of change means for testing, in the order a tester should care about. */
export const KIND_ADVICE = {
    routes: 'New or changed pages and endpoints: open each one, as each role.',
    permissions: 'Who may do what changed: try each action as a role that should and one that should not.',
    validation: 'What the forms accept changed: boundaries, required fields and the exact messages.',
    screens: 'What users see changed: every control on those screens, empty and error states, long text.',
    server: 'Behaviour behind the screens changed: the flows that call it, and everywhere their results show.',
    data: 'Stored data changed: existing records still show and edit correctly, and new fields save.',
    config: 'Settings or dependencies changed: a quick pass over the main flows (smoke).',
    styles: 'Looks changed: layout at desktop and mobile sizes.',
    tests: "The app's own tests changed: read them for the intended behaviour.",
    other: 'Other files: read them to decide.',
};

/**
 * @param {string} path
 * @returns {string}
 */
export function kindOf(path) {
    return FILE_KINDS.find(([, pattern]) => pattern.test(path))?.[0] ?? 'other';
}

/**
 * Parses `git diff --name-status` output.
 *
 * @param {string} output
 * @returns {{ path: string, status: string }[]}
 */
export function parseNameStatus(output) {
    const files = [];
    for (const line of output.split('\n')) {
        const parts = line.split('\t');
        if (parts.length < 2) {
            continue;
        }
        const code = parts[0].charAt(0);
        const status = { A: 'added', M: 'changed', D: 'deleted', R: 'renamed', C: 'copied', T: 'changed' }[code] ?? 'changed';
        files.push({ path: parts.at(-1), status });
    }
    return files;
}

/**
 * URL paths that added lines in route files seem to define, such as
 * Route::get('discipline/cases/{case}', …) or path("cases/<int:id>/", …).
 *
 * @param {string} patch the diff of the route files
 * @returns {string[]}
 */
export function routeHints(patch) {
    const hints = new Set();
    for (const line of patch.split('\n')) {
        if (!line.startsWith('+') || line.startsWith('+++')) {
            continue;
        }
        for (const match of line.matchAll(/['"`](\/?[A-Za-z0-9_{}<>:.\-]+(?:\/[A-Za-z0-9_{}<>:.\-]*)+|\/[A-Za-z0-9_{}<>:.\-]+)['"`]/g)) {
            const path = match[1];
            if (/\.(php|js|ts|tsx|jsx|vue|css|json)$/i.test(path) || path.includes('::')) {
                continue;
            }
            hints.add(path.startsWith('/') ? path : `/${path}`);
        }
    }
    return [...hints].slice(0, 40);
}

/**
 * Saved features whose start page shares a meaningful part of its path with a changed route,
 * so their tests are worth rerunning.
 *
 * @param {{ feature: string, startPath?: string }[]} features
 * @param {string[]} hints
 * @returns {string[]} feature folder names
 */
export function relatedFeatures(features, hints) {
    const words = (path) =>
        String(path ?? '')
            .toLowerCase()
            .split(/[/?#]/)
            .filter((part) => part.length > 2 && !/^[{<:]/.test(part) && !/^\d+$/.test(part));
    const hintWords = new Set(hints.flatMap(words));
    return features.filter((entry) => words(entry.startPath).some((word) => hintWords.has(word))).map((entry) => entry.feature);
}
