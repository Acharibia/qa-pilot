import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

/**
 * Reads a run's results.json and checks it against the schema, then checks that every
 * file it points at exists.
 *
 * @param {{ pluginRoot: string, runDirectory: string }} options
 * @returns {{ results: any | null, problems: string[], missingFiles: string[] }}
 */
export function loadResults({ pluginRoot, runDirectory }) {
    const file = join(runDirectory, 'results.json');
    if (!existsSync(file)) {
        return { results: null, problems: [`${file} does not exist yet`], missingFiles: [] };
    }

    let results;
    try {
        results = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
        return { results: null, problems: [`results.json is not valid JSON: ${error.message}`], missingFiles: [] };
    }

    const schema = JSON.parse(readFileSync(join(pluginRoot, 'templates', 'results.schema.json'), 'utf8'));
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
    if (!validate(results)) {
        return { results, problems: describeErrors(validate.errors ?? []), missingFiles: [] };
    }

    const problems = checkConsistency(results);
    const missingFiles = referencedFiles(results).filter((path) => !existsSync(join(runDirectory, path)));
    return { results, problems, missingFiles };
}

/**
 * @param {any} results
 * @returns {string[]}
 */
function checkConsistency(results) {
    const problems = [];
    const counts = { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    for (const scenario of results.scenarios) {
        counts[scenario.status] += 1;
    }
    for (const [status, count] of Object.entries(counts)) {
        if (results.summary[status] !== count) {
            problems.push(`summary.${status} is ${results.summary[status]} but ${count} scenario(s) are ${status}`);
        }
    }
    const ids = results.scenarios.map((scenario) => scenario.id);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (duplicates.length > 0) {
        problems.push(`scenario ids repeat: ${[...new Set(duplicates)].join(', ')}`);
    }
    return problems;
}

/**
 * @param {any} results
 * @returns {string[]}
 */
export function referencedFiles(results) {
    const paths = [];
    for (const scenario of results.scenarios) {
        paths.push(scenario.video, scenario.trace, scenario.console, scenario.network);
        for (const step of scenario.steps) {
            paths.push(step.screenshot);
        }
        paths.push(...(scenario.failure?.evidence.screenshots ?? []));
    }
    return [...new Set(paths.filter((path) => typeof path === 'string' && path !== ''))];
}

/**
 * Turns schema errors into lines a person (or Claude) can act on.
 *
 * @param {import('ajv').ErrorObject[]} errors
 * @returns {string[]}
 */
function describeErrors(errors) {
    const lines = errors
        .filter((error) => error.keyword !== 'if' && error.keyword !== 'oneOf')
        .map((error) => {
            const where = error.instancePath === '' ? 'results.json' : error.instancePath.slice(1).replaceAll('/', '.');
            if (error.keyword === 'required') {
                return `${where}: missing "${error.params.missingProperty}"`;
            }
            if (error.keyword === 'additionalProperties') {
                return `${where}: unexpected field "${error.params.additionalProperty}"`;
            }
            if (error.keyword === 'enum') {
                return `${where}: must be one of ${error.params.allowedValues.map((value) => JSON.stringify(value)).join(', ')}`;
            }
            return `${where}: ${error.message}`;
        });
    return [...new Set(lines)];
}
