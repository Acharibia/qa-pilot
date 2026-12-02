import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { findProfileFile } from './lib/profile.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/** The sample files shipped in fixtures/, and what each one checks. */
export const FIXTURES = {
    'sample.pdf': 'a one-page PDF document',
    'sample.jpg': 'a JPEG photo, 640×400',
    'sample.png': 'a PNG picture, 640×400',
    'sample.webp': 'a WebP picture, 640×400',
    'sample.txt': 'a plain text file, which most document and photo fields should refuse',
    'sample.csv': 'a CSV with decimals, zero, a negative amount, a comma inside quotes and 29 February 2026 (not a real date)',
    'text-named-as.png': 'text named .png: a field that trusts the file name accepts it, one that reads the contents refuses it',
    'empty.pdf': 'an empty file named .pdf, which should be refused',
};

/**
 * Sample files for testing uploads.
 *
 * Usage:
 *   qa-pilot fixtures                                   list the sample files with their full paths
 *   qa-pilot fixtures large --mb <size> [--type pdf|png|jpg] [--out <folder>]
 *       make a file of that size, for checking upload limits; it goes into the open run's
 *       fixtures/ folder, or --out
 *
 * @param {{ pluginRoot: string, args: string[] }} context
 * @returns {Promise<number>}
 */
export async function run({ pluginRoot, args }) {
    const { positional, flags } = parseArgs(args);
    const folder = join(pluginRoot, 'fixtures');

    if (positional[0] === 'large') {
        const megabytes = Number(flags.mb);
        if (!Number.isFinite(megabytes) || megabytes <= 0 || megabytes > 500) {
            return print({ ok: false, error: 'Give the size in megabytes, up to 500: qa-pilot fixtures large --mb 11' });
        }
        const type = typeof flags.type === 'string' ? flags.type : 'pdf';
        if (!['pdf', 'png', 'jpg'].includes(type)) {
            return print({ ok: false, error: '--type is pdf, png or jpg' });
        }
        const out = typeof flags.out === 'string' ? resolve(flags.out) : defaultOutput(flags.profile);
        mkdirSync(out, { recursive: true });
        const file = join(out, `large-${String(megabytes).replace('.', '_')}mb.${type}`);
        writeLargeFile(join(folder, `sample.${type}`), file, Math.round(megabytes * 1024 * 1024));
        return print({ ok: true, file, bytes: Math.round(megabytes * 1024 * 1024) });
    }

    return print({ ok: true, folder, files: Object.entries(FIXTURES).map(([name, about]) => ({ path: join(folder, name), about })) });
}

/**
 * Writes a real file of the sample's type, padded to the size asked for, so a server that
 * checks the contents still sees a PDF or a picture.
 *
 * @param {string} sample
 * @param {string} target
 * @param {number} bytes
 */
export function writeLargeFile(sample, target, bytes) {
    const start = readFileSync(sample);
    const descriptor = openSync(target, 'w');
    try {
        writeSync(descriptor, start);
        const chunk = Buffer.alloc(1024 * 1024, 0x20);
        let written = start.length;
        while (written < bytes) {
            const size = Math.min(chunk.length, bytes - written);
            writeSync(descriptor, chunk, 0, size);
            written += size;
        }
    } finally {
        closeSync(descriptor);
    }
}

/**
 * @param {string | true | undefined} profileFlag
 * @returns {string}
 */
function defaultOutput(profileFlag) {
    const workspace = join(dirname(findProfileFile(profileFlag)), WORKSPACE_FOLDER);
    const active = readActiveRun(workspace);
    return active ? join(active.runDirectory, 'fixtures') : resolve('fixtures');
}

/**
 * @param {Record<string, any>} result
 * @returns {number}
 */
function print(result) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
}
