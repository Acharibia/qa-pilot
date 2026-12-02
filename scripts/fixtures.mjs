import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { dataDirectory, findProfileFile } from './lib/profile.mjs';
import { loadChromium } from './lib/session.mjs';
import { readActiveRun, WORKSPACE_FOLDER } from './lib/workspace.mjs';

/** Raise when the sample files change, so they are made again. */
const FIXTURES_VERSION = '1';

/** The sample files, made on first use in the data folder, and what each one checks. */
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
 * Sample files for testing uploads. They are made on this computer the first time they are
 * needed (the pictures and PDF with the bundled Chromium), so the plugin ships no binary files.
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
    const folder = await ensureFixtures(pluginRoot);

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
 * Makes the sample files in the data folder unless they are already there.
 *
 * @param {string} pluginRoot
 * @returns {Promise<string>} the folder holding them
 */
export async function ensureFixtures(pluginRoot) {
    const folder = join(dataDirectory(), 'fixtures');
    const marker = join(folder, '.version');
    if (existsSync(marker) && readFileSync(marker, 'utf8') === FIXTURES_VERSION && Object.keys(FIXTURES).every((name) => existsSync(join(folder, name)))) {
        return folder;
    }
    mkdirSync(folder, { recursive: true });

    writeFileSync(join(folder, 'sample.txt'), 'QA Pilot sample text file. Most upload fields should refuse it.\n');
    writeFileSync(
        join(folder, 'sample.csv'),
        'name,amount,date\nQA Sample One,150.75,2026-12-31\nQA Sample Two,0,2027-01-01\n"Comma, Inside",-5,2026-02-29\n',
    );
    writeFileSync(join(folder, 'text-named-as.png'), 'This is text with a .png name: an upload that trusts the extension accepts it.\n');
    writeFileSync(join(folder, 'empty.pdf'), '');

    const browser = await loadChromium(pluginRoot).launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
        await page.setContent(
            '<body style="font-family: sans-serif; padding: 40px"><h1>QA Pilot sample document</h1><p>A one-page PDF for testing uploads. It contains no real data.</p></body>',
        );
        writeFileSync(join(folder, 'sample.pdf'), await page.pdf({ format: 'A4' }));
        for (const [type, name] of [
            ['image/jpeg', 'sample.jpg'],
            ['image/png', 'sample.png'],
            ['image/webp', 'sample.webp'],
        ]) {
            const dataUrl = await page.evaluate((mimeType) => {
                const canvas = document.createElement('canvas');
                canvas.width = 640;
                canvas.height = 400;
                const context = canvas.getContext('2d');
                context.fillStyle = '#0B5A3A';
                context.fillRect(0, 0, 640, 400);
                context.fillStyle = '#E5A11B';
                context.beginPath();
                context.arc(320, 200, 90, 0, Math.PI * 2);
                context.fill();
                context.fillStyle = '#ffffff';
                context.font = 'bold 28px sans-serif';
                context.fillText('QA Pilot sample image', 170, 360);
                return canvas.toDataURL(mimeType, 0.85);
            }, type);
            writeFileSync(join(folder, name), Buffer.from(dataUrl.split(',')[1], 'base64'));
        }
    } finally {
        await browser.close();
    }
    writeFileSync(marker, FIXTURES_VERSION);
    return folder;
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
