import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

/** Text that usually means a value or a translation never made it into the file. */
const SUSPICIOUS = [
    [/\bundefined\b/, 'the word "undefined"'],
    [/\bNaN\b/, '"NaN" (a number that failed to work out)'],
    [/\[object Object\]/, '"[object Object]"'],
    [/\{\{\s*[\w.]+\s*\}\}|\$\{[\w.]+\}/, 'a template placeholder left in, such as {{ name }}'],
    [/(^|\s):(attribute|value|count|name)\b/, 'a translation placeholder left in, such as :attribute'],
];

/**
 * What a file is and what it holds, to check a download: a PDF's text page by page, a CSV's
 * rows, a picture's size, an Office file's text, and anything that looks wrong.
 *
 * @param {string} path
 * @param {{ maxText?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function inspectFile(path, options = {}) {
    const result = await readContents(path, options);
    const expected = EXPECTED_KINDS[path.split('.').at(-1)?.toLowerCase() ?? ''];
    if (expected && result.kind !== 'empty' && !expected.includes(result.kind)) {
        result.problems = [...(result.problems ?? []), `Its name says .${path.split('.').at(-1)} but it holds ${result.kind === 'image' ? `a ${result.format} picture` : `${result.kind} content`}.`];
    }
    return result;
}

/** What each file extension should hold. */
const EXPECTED_KINDS = {
    pdf: ['pdf'],
    png: ['image'],
    jpg: ['image'],
    jpeg: ['image'],
    gif: ['image'],
    webp: ['image'],
    csv: ['csv', 'text'],
    xlsx: ['xlsx'],
    docx: ['docx'],
    pptx: ['pptx'],
    json: ['json'],
};

/**
 * @param {string} path
 * @param {{ maxText?: number }} options
 * @returns {Promise<Record<string, any>>}
 */
async function readContents(path, { maxText = 4000 } = {}) {
    const bytes = readFileSync(path);
    const info = { name: basename(path), bytes: statSync(path).size };
    const problems = [];
    if (bytes.length === 0) {
        return { ...info, kind: 'empty', problems: ['The file is empty.'] };
    }

    const head = bytes.subarray(0, 16);
    if (head.subarray(0, 5).toString('latin1') === '%PDF-') {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
        const pages = [];
        for (let number = 1; number <= document.numPages; number++) {
            const content = await (await document.getPage(number)).getTextContent();
            pages.push(
                content.items
                    .map((item) => item.str ?? '')
                    .join(' ')
                    .replace(/\s+/g, ' ')
                    .trim(),
            );
        }
        const metadata = await document.getMetadata().catch(() => null);
        const text = pages.join('\n\n');
        if (text.trim() === '') {
            problems.push('The PDF has no text: it is blank, or only pictures of text.');
        }
        problems.push(...suspiciousText(text));
        return { ...info, kind: 'pdf', pages: pages.length, title: metadata?.info?.Title || null, text: clip(text, maxText), textByPage: pages.map((page) => clip(page, 1500)), problems };
    }

    const picture = pictureSize(bytes);
    if (picture) {
        const extension = path.split('.').at(-1)?.toLowerCase();
        if (['png', 'gif', 'webp'].includes(extension ?? '') && extension !== picture.format) {
            problems.push(`Its name says .${extension} but it is a ${picture.format} picture.`);
        }
        if (['jpg', 'jpeg'].includes(extension ?? '') && picture.format !== 'jpeg') {
            problems.push(`Its name says .${extension} but it is a ${picture.format} picture.`);
        }
        return { ...info, kind: 'image', ...picture, problems };
    }

    if (head.subarray(0, 2).toString('latin1') === 'PK') {
        return { ...info, ...officeText(path, maxText) };
    }

    if (bytes.subarray(0, 8192).includes(0)) {
        return { ...info, kind: 'binary', problems };
    }

    const text = bytes.toString('utf8').replace(/^﻿/, '');
    problems.push(...suspiciousText(text));
    if (/\.json$/i.test(path) || /^\s*[[{]/.test(text)) {
        try {
            const value = JSON.parse(text);
            return { ...info, kind: 'json', topLevel: Array.isArray(value) ? `a list of ${value.length}` : `an object with ${Object.keys(value).length} keys`, text: clip(text, maxText), problems };
        } catch {
            // Not JSON after all.
        }
    }
    if (/\.(csv|tsv)$/i.test(path) || looksLikeCsv(text)) {
        const rows = parseCsv(text).filter((row) => row.some((cell) => cell !== ''));
        const width = rows[0]?.length ?? 0;
        const uneven = rows.map((row, index) => ({ line: index + 1, cells: row.length })).filter((row) => row.cells !== width);
        if (uneven.length > 0) {
            problems.push(`${uneven.length} row(s) have a different number of columns from the header (${width}), first at line ${uneven[0].line}.`);
        }
        return { ...info, kind: 'csv', columns: rows[0] ?? [], rows: Math.max(0, rows.length - 1), firstRows: rows.slice(1, 21), problems };
    }
    return { ...info, kind: 'text', lines: text.split('\n').length, text: clip(text, maxText), problems };
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function suspiciousText(text) {
    return SUSPICIOUS.filter(([pattern]) => pattern.test(text))
        .map(([pattern, label]) => `Contains ${label}: "${clip(pattern.exec(text)?.[0] ?? '', 60)}".`);
}

/**
 * Splits CSV text into rows and cells, keeping separators and line breaks inside quotes. The
 * separator (comma, semicolon or tab) is the commonest one in the first line.
 *
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
    const firstLine = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
    const separator = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') {
                cell += '"';
                index++;
            } else if (character === '"') {
                quoted = false;
            } else {
                cell += character;
            }
        } else if (character === '"') {
            quoted = true;
        } else if (character === separator) {
            row.push(cell);
            cell = '';
        } else if (character === '\n' || character === '\r') {
            if (character === '\r' && text[index + 1] === '\n') {
                index++;
            }
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else {
            cell += character;
        }
    }
    if (cell !== '' || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeCsv(text) {
    const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 5);
    return lines.length > 1 && lines.every((line) => line.split(',').length > 1 && line.split(',').length === lines[0].split(',').length);
}

/**
 * The size of a PNG, JPEG, GIF or WebP picture, read from its header.
 *
 * @param {Buffer} bytes
 * @returns {{ format: string, width: number, height: number } | null}
 */
export function pictureSize(bytes) {
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return { format: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (bytes.subarray(0, 6).toString('latin1').startsWith('GIF8')) {
        return { format: 'gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    }
    if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') {
        const chunk = bytes.subarray(12, 16).toString('latin1');
        if (chunk === 'VP8X') {
            return { format: 'webp', width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
        }
        if (chunk === 'VP8L') {
            const bits = bytes.readUInt32LE(21);
            return { format: 'webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
        }
        return { format: 'webp', width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
        let offset = 2;
        while (offset < bytes.length - 9) {
            if (bytes[offset] !== 0xff) {
                offset++;
                continue;
            }
            const marker = bytes[offset + 1];
            if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                return { format: 'jpeg', width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
            }
            offset += 2 + bytes.readUInt16BE(offset + 2);
        }
        return { format: 'jpeg', width: 0, height: 0 };
    }
    return null;
}

/**
 * The text of an Excel, Word or PowerPoint file, through the system unzip command.
 *
 * @param {string} path
 * @param {number} maxText
 * @returns {Record<string, any>}
 */
function officeText(path, maxText) {
    const list = spawnSync('unzip', ['-Z1', path], { encoding: 'utf8' });
    if (list.error || list.status !== 0) {
        return { kind: 'zip', problems: ['Could not open it as a zip archive (is the "unzip" command installed?).'] };
    }
    const entries = list.stdout.split('\n').filter(Boolean);
    const read = (pattern) =>
        entries
            .filter((entry) => pattern.test(entry))
            .map((entry) => spawnSync('unzip', ['-p', path, entry], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).stdout ?? '')
            .join('\n')
            .replace(/<\/(w:p|a:p|row)>/g, '\n')
            .replace(/<\/(t|c|w:t|a:t)>/g, ' ')
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/[ \t]+/g, ' ')
            .trim();
    let kind = 'zip';
    let text = '';
    if (entries.includes('xl/workbook.xml')) {
        kind = 'xlsx';
        text = read(/^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/);
    } else if (entries.includes('word/document.xml')) {
        kind = 'docx';
        text = read(/^word\/document\.xml$/);
    } else if (entries.some((entry) => entry.startsWith('ppt/slides/'))) {
        kind = 'pptx';
        text = read(/^ppt\/slides\/slide\d+\.xml$/);
    }
    return { kind, entries: entries.length, ...(text ? { text: clip(text, maxText) } : {}), problems: text ? suspiciousText(text) : [] };
}

/**
 * @param {string} text
 * @param {number} length
 * @returns {string}
 */
function clip(text, length) {
    return text.length > length ? `${text.slice(0, length)}…` : text;
}
