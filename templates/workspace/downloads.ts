// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
// Reading what a test downloaded, so a test can check a PDF's or CSV's contents, not just that a file arrived.
import { readFile } from 'node:fs/promises';
import type { Download } from '@playwright/test';

export type DownloadContents = {
    name: string;
    kind: 'pdf' | 'csv' | 'text' | 'other';
    /** All the text: a PDF's pages joined with blank lines, or the file as text. */
    text: string;
    /** A PDF's text, one entry per page. */
    pages: string[];
    /** A CSV's rows, header first. */
    rows: string[][];
};

/**
 * Saves a download and reads its contents.
 *
 * const download = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download PDF' }).click()]).then(([file]) => file);
 * const pdf = await readDownload(download);
 * expect(pdf.text).toContain('GHS 1,234.50');
 */
export async function readDownload(download: Download): Promise<DownloadContents> {
    const name = download.suggestedFilename();
    const path = await download.path();
    const bytes = await readFile(path);
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
        const pages = await pdfPages(bytes);
        return { name, kind: 'pdf', text: pages.join('\n\n'), pages, rows: [] };
    }
    const text = bytes.toString('utf8').replace(/^﻿/, '');
    if (/\.csv$/i.test(name)) {
        return { name, kind: 'csv', text, pages: [], rows: parseCsv(text) };
    }
    const isText = !bytes.subarray(0, 4096).includes(0);
    return { name, kind: isText ? 'text' : 'other', text: isText ? text : '', pages: [], rows: [] };
}

async function pdfPages(bytes: Buffer): Promise<string[]> {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
        const content = await (await document.getPage(number)).getTextContent();
        pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ').trim());
    }
    return pages;
}

/** Splits CSV text into rows and cells, keeping separators and line breaks inside quotes. The separator (comma, semicolon or tab) is the commonest one in the first line. */
export function parseCsv(text: string): string[][] {
    const firstLine = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
    const separator = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
    const rows: string[][] = [];
    let row: string[] = [];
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
