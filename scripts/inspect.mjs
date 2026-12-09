import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { inspectFile } from './lib/files.mjs';
import { redact } from './lib/network.mjs';

/**
 * Reads a file, usually one the app downloaded, so its contents can be checked against the
 * screen: a PDF's text, a CSV's columns and rows, a picture's size, an Office file's text, and
 * anything that looks wrong (empty, no text, "undefined", placeholders left in, uneven rows).
 *
 * Usage: qa-pilot inspect <file> [--max <characters of text>] [--raw]
 *   Personal data in the text is redacted unless --raw.
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ args }) {
    const { positional, flags } = parseArgs(args);
    const file = positional[0] ? resolve(positional[0]) : null;
    if (!file || !existsSync(file)) {
        return print({ ok: false, error: file ? `No file at ${file}` : 'Use: qa-pilot inspect <file>' });
    }
    const result = await inspectFile(file, { maxText: Number(flags.max) > 0 ? Number(flags.max) : 4000 });
    const shown = flags.raw === true ? result : redactStrings(result);
    return print({ ok: true, path: file, ...shown });
}

/**
 * Redacts every piece of text in a result, leaving numbers and structure alone.
 *
 * @param {any} value
 * @returns {any}
 */
function redactStrings(value) {
    if (typeof value === 'string') {
        return redact(value);
    }
    if (Array.isArray(value)) {
        return value.map(redactStrings);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'name' ? item : redactStrings(item)]));
    }
    return value;
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
