// Managed by QA Pilot: rewritten at the start of every run, so changes here are lost.
// Scripts QA Pilot adds to the pages it tests. Each runs inside the page (passed to
// addInitScript), so it can only use what the page itself has.

/**
 * Records how fast each page loaded: time to first byte, first and largest paint, layout
 * shift and load, per page, in sessionStorage under __qaPilotSpeed. window.__qaPilotSpeedNow()
 * gives the current page's figures so far.
 */
function speedScript() {
    if (window.__qaPilotSpeedNow) {
        return;
    }
    const key = '__qaPilotSpeed';
    const figures = { lcp: null, fcp: null, cls: 0 };
    const observe = (type, callback) => {
        try {
            new PerformanceObserver((list) => list.getEntries().forEach(callback)).observe({ type, buffered: true });
        } catch {
            // Not supported in this browser.
        }
    };
    observe('largest-contentful-paint', (entry) => (figures.lcp = Math.round(entry.startTime)));
    observe('paint', (entry) => {
        if (entry.name === 'first-contentful-paint') {
            figures.fcp = Math.round(entry.startTime);
        }
    });
    observe('layout-shift', (entry) => {
        if (!entry.hadRecentInput) {
            figures.cls = Math.round((figures.cls + entry.value) * 1000) / 1000;
        }
    });
    const now = () => {
        const navigation = performance.getEntriesByType('navigation')[0];
        return {
            path: location.pathname + location.search,
            at: new Date().toISOString(),
            ttfb: navigation ? Math.round(navigation.responseStart) : null,
            fcp: figures.fcp,
            lcp: figures.lcp,
            cls: figures.cls,
            domContentLoaded: navigation && navigation.domContentLoadedEventEnd ? Math.round(navigation.domContentLoadedEventEnd) : null,
            load: navigation && navigation.loadEventEnd ? Math.round(navigation.loadEventEnd) : null,
        };
    };
    let saved = false;
    const save = () => {
        if (saved) {
            return;
        }
        saved = true;
        try {
            const list = JSON.parse(sessionStorage.getItem(key) || '[]');
            list.push(now());
            sessionStorage.setItem(key, JSON.stringify(list.slice(-200)));
        } catch {
            // Storage may be unavailable (sandboxed frames).
        }
    };
    window.__qaPilotSpeedNow = now;
    window.__qaPilotSpeedAll = () => {
        try {
            return JSON.parse(sessionStorage.getItem(key) || '[]').concat(saved ? [] : [now()]);
        } catch {
            return [now()];
        }
    };
    addEventListener('pagehide', save);
}

/**
 * Hides personal data in what the page shows, for screenshots and videos that may be shared:
 * email addresses and phone numbers are covered with a bar (without changing the page, through
 * the CSS Custom Highlight API), and elements matching the given selectors are blurred.
 *
 * @param {{ selectors: string[] }} options
 */
function privacyScript(options) {
    if (window.__qaPilotPrivacy) {
        return;
    }
    window.__qaPilotPrivacy = true;
    const pattern = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w-])\+?\d[\d ()-]{7,}\d(?![\w-])/g;
    const style = () => {
        if (document.getElementById('qa-pilot-privacy')) {
            return;
        }
        const element = document.createElement('style');
        element.id = 'qa-pilot-privacy';
        element.textContent =
            '::highlight(qa-pilot-private) { background-color: #1f1f1f; color: #1f1f1f; }' +
            (options.selectors.length > 0 ? `${options.selectors.join(',')} { filter: blur(8px) !important; }` : '');
        (document.head || document.documentElement).appendChild(element);
    };
    const mark = () => {
        if (!document.body || typeof Highlight === 'undefined') {
            return;
        }
        style();
        const ranges = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.data || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(node.parentNode?.nodeName ?? '')) {
                continue;
            }
            for (const match of node.data.matchAll(pattern)) {
                if (/^\d{4}-\d{2}-\d{2}/.test(match[0])) {
                    continue;
                }
                const range = new Range();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                ranges.push(range);
            }
        }
        CSS.highlights.set('qa-pilot-private', new Highlight(...ranges));
    };
    let timer = null;
    const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(mark, 50);
    };
    new MutationObserver(schedule).observe(document, { subtree: true, childList: true, characterData: true });
    document.addEventListener('DOMContentLoaded', mark);
    schedule();
}

/**
 * Changes the page's text to check it copes with translations: "pseudo" makes every text
 * longer and accented, between ⟦ and ⟧, so cut-off and untranslated text stand out; "rtl" lays
 * the page out right to left.
 *
 * @param {{ mode: 'pseudo' | 'rtl' }} options
 */
function textScript(options) {
    if (window.__qaPilotTextMode) {
        return;
    }
    window.__qaPilotTextMode = options.mode;
    if (options.mode === 'rtl') {
        const apply = () => document.documentElement && document.documentElement.setAttribute('dir', 'rtl');
        apply();
        new MutationObserver(() => document.documentElement.getAttribute('dir') !== 'rtl' && apply()).observe(document, { subtree: false, attributes: true, attributeFilter: ['dir'], childList: true });
        document.addEventListener('DOMContentLoaded', apply);
        return;
    }
    const accents = { a: 'à', e: 'é', i: 'î', o: 'ö', u: 'ü', c: 'ç', n: 'ñ', y: 'ý', A: 'Å', E: 'É', I: 'Î', O: 'Ö', U: 'Ü', C: 'Ç', N: 'Ñ' };
    const stretch = (text) => {
        if (!/[A-Za-z]/.test(text) || text.includes('⟦')) {
            return text;
        }
        const core = text.trim();
        const accented = core.replace(/[aeiouycnAEIOUCN]/g, (letter) => accents[letter] ?? letter);
        const padding = '·'.repeat(Math.max(2, Math.ceil(core.length * 0.4)));
        return text.replace(core, `⟦${accented} ${padding}⟧`);
    };
    const skip = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|CODE|PRE)$/;
    const change = (root) => {
        if (!root) {
            return;
        }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.data.trim() && !skip.test(node.parentNode?.nodeName ?? '') && !node.parentNode?.isContentEditable) {
                const changed = stretch(node.data);
                if (changed !== node.data) {
                    node.data = changed;
                }
            }
        }
        for (const element of root.querySelectorAll ? root.querySelectorAll('[placeholder],[title]') : []) {
            for (const name of ['placeholder', 'title']) {
                const value = element.getAttribute(name);
                if (value && !value.includes('⟦')) {
                    element.setAttribute(name, stretch(value));
                }
            }
        }
    };
    let timer = null;
    new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => change(document.body), 30);
    }).observe(document, { subtree: true, childList: true, characterData: true });
    document.addEventListener('DOMContentLoaded', () => change(document.body));
}

module.exports = { speedScript, privacyScript, textScript };
