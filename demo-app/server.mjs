#!/usr/bin/env node
// Club Fees: a small invoices app for checking how well QA Pilot finds bugs.
// It runs clean, or with deliberate bugs (--bugs or DEMO_BUGS=1) listed in answer-key.json.
// Plain Node, no dependencies, data kept in memory (restart, or POST /__reset, to start over).
//
//   node demo-app/server.mjs [--bugs] [--port 4310]
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const withBugs = args.includes('--bugs') || process.env.DEMO_BUGS === '1';
const port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : Number(process.env.PORT ?? 4310);
const PAGE_SIZE = 10;

const USERS = {
    'owner@demo.test': { password: 'owner-pass', role: 'owner', name: 'Ama Owusu' },
    'viewer@demo.test': { password: 'viewer-pass', role: 'viewer', name: 'Kofi Mensah' },
};
const CLUBS = ['Accra Hearts', 'Kumasi Eagles', 'Tema Harbour', 'Cape Coast Dolphins', 'Tamale Stars', 'Ho United', 'Sunyani Lions', 'Koforidua Rangers'];

/** @type {Map<string, { email: string }>} */
const sessions = new Map();
/** @type {{ id: number, club: string, amount: number, issued: string, due: string, payments: { amount: number, at: string }[] }[]} */
let invoices = [];
let nextId = 1;

function seed() {
    invoices = [];
    nextId = 1;
    for (let index = 0; index < 23; index++) {
        const amount = [450, 1250, 300, 2000, 875.5][index % 5];
        const day = String((index % 27) + 1).padStart(2, '0');
        invoices.push({ id: nextId++, club: CLUBS[index % CLUBS.length], amount, issued: `2026-11-${day}`, due: `2026-12-${day}`, payments: [] });
    }
}
seed();

const paid = (invoice) => invoice.payments.reduce((total, payment) => total + payment.amount, 0);
const balance = (invoice) => Math.round((invoice.amount - paid(invoice)) * 100) / 100;

/** B7: money shows without a thousands separator or two decimals. */
function money(value) {
    if (withBugs) {
        return `GHS ${value}`;
    }
    return `GHS ${value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const escape = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function page(title, body, user) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Club Fees</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#1c1c1a;background:#f6f6f3}
header{display:flex;justify-content:space-between;align-items:center;padding:12px 24px;background:#0b5a3a;color:#fff}
header a,header button{color:#fff}
main{max-width:900px;margin:24px auto;padding:0 24px}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{text-align:left;padding:8px;border-bottom:1px solid #e3e2dd}
.error{color:#b42318}.errors{background:#fdeceb;padding:8px 12px;border-radius:6px}
form.inline{display:inline}
label{display:block;margin-top:10px}
.empty{padding:24px;text-align:center;color:#6a6a64}
</style></head>
<body>
<header><strong>Club Fees</strong>${
        user
            ? `<span>${escape(user.name)} (${escape(user.role)}) <form class="inline" method="post" action="/sign-out"><button>Sign out</button></form></span>`
            : ''
    }</header>
<main><h1>${escape(title)}</h1>${body}</main>
</body></html>`;
}

function readBody(request) {
    return new Promise((resolve) => {
        let raw = '';
        request.on('data', (chunk) => (raw += chunk));
        request.on('end', () => resolve(Object.fromEntries(new URLSearchParams(raw))));
    });
}

function send(response, status, html, headers = {}) {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
    response.end(html);
}

const redirect = (response, location, headers = {}) => send(response, 303, '', { location, ...headers });

function currentUser(request) {
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
    const session = sid ? sessions.get(sid) : undefined;
    return session ? { email: session.email, ...USERS[session.email] } : null;
}

function signInPage(error = '', email = '') {
    return page(
        'Sign in',
        `${error ? `<p class="errors" role="alert">${escape(error)}</p>` : ''}
<form method="post" action="/sign-in">
<label>Email <input name="email" type="email" value="${escape(email)}" required></label>
<label>Password <input name="password" type="password" required></label>
<p><button>Sign in</button></p>
</form>
<p class="empty">Demo accounts: owner@demo.test / owner-pass, viewer@demo.test / viewer-pass</p>`,
    );
}

function invoiceList(request, user, url) {
    const search = (url.searchParams.get('search') ?? '').trim();
    const requestedPage = Math.max(1, Number(url.searchParams.get('page')) || 1);
    // B3: search is case-sensitive.
    const matches = invoices.filter((invoice) => (withBugs ? invoice.club.includes(search) : invoice.club.toLowerCase().includes(search.toLowerCase())));
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    // B12: with bugs, a page past the end is shown as asked ("31–23 of 23, Page 4 of 3") instead of the last page.
    const pageNumber = withBugs ? requestedPage : Math.min(requestedPage, pages);
    // B4: page 2 onwards starts one row early, repeating the last invoice of the page before.
    const start = (pageNumber - 1) * PAGE_SIZE - (withBugs && pageNumber > 1 ? 1 : 0);
    const rows = matches.slice(start, start + PAGE_SIZE);

    const from = matches.length === 0 ? 0 : (pageNumber - 1) * PAGE_SIZE + 1;
    const to = Math.min(pageNumber * PAGE_SIZE, matches.length);
    const query = (number) => `?${new URLSearchParams({ ...(search ? { search } : {}), page: String(number) })}`;

    // B8: the list shows the invoiced amount as the balance, so it doesn't change after a payment.
    const shownBalance = (invoice) => (withBugs ? invoice.amount : balance(invoice));
    const table =
        rows.length > 0
            ? `<table><thead><tr><th>Invoice</th><th>Club</th><th>Due</th><th>Balance</th></tr></thead><tbody>${rows
                  .map(
                      (invoice) =>
                          `<tr><td><a href="/invoices/${invoice.id}">#${invoice.id}</a></td><td>${escape(invoice.club)}</td><td>${invoice.due}</td><td>${money(shownBalance(invoice))}</td></tr>`,
                  )
                  .join('')}</tbody></table>`
            : withBugs
              ? '<table><thead><tr><th>Invoice</th><th>Club</th><th>Due</th><th>Balance</th></tr></thead><tbody></tbody></table>' // B9: no empty state
              : '<p class="empty" role="status">No invoices match.</p>';

    return page(
        'Invoices',
        `<form method="get" action="/invoices" id="search-form">
<label>Search <input type="search" name="search" value="${escape(search)}" aria-label="Search invoices"></label>
</form>
${user.role === 'owner' ? '<p><a href="/invoices/new">New invoice</a></p>' : ''}
${table}
<nav aria-label="Pagination"><p>${from}–${to} of ${matches.length}</p>
${pageNumber > 1 ? `<a href="/invoices${query(pageNumber - 1)}">Previous</a>` : ''}
${pageNumber < pages ? `<a href="/invoices${query(pageNumber + 1)}">Next</a>` : ''}
<span>Page ${pageNumber} of ${pages}</span></nav>
<script>
const input = document.querySelector('input[name=search]');
let timer;
input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => document.getElementById('search-form').submit(), 400); });
</script>`,
        user,
    );
}

function invoiceForm(user, values = {}, errors = {}) {
    const error = (field) => (errors[field] ? `<span class="error" id="${field}-error">${escape(errors[field])}</span>` : '');
    return page(
        'New invoice',
        `${Object.keys(errors).length ? '<p class="errors" role="alert">Please fix the errors below.</p>' : ''}
<form method="post" action="/invoices">
<label>Club <select name="club"><option value="">Choose a club</option>${CLUBS.map(
            (club) => `<option${values.club === club ? ' selected' : ''}>${escape(club)}</option>`,
        ).join('')}</select></label>${error('club')}
<label>Amount (GHS) <input name="amount" inputmode="decimal" value="${escape(values.amount ?? '')}"></label>${error('amount')}
<label>Issued on <input name="issued" type="date" value="${escape(values.issued ?? '2026-12-01')}"></label>${error('issued')}
<label>Due on <input name="due" type="date" value="${escape(values.due ?? '2026-12-31')}"></label>${error('due')}
<p><button>Create invoice</button> <a href="/invoices">Cancel</a></p>
</form>`,
        user,
    );
}

function validateInvoice(values) {
    const errors = {};
    if (!CLUBS.includes(values.club)) {
        errors.club = 'Choose a club.';
    }
    const amount = Number(values.amount);
    if (values.amount === undefined || values.amount.trim() === '' || Number.isNaN(amount)) {
        errors.amount = 'Enter an amount.';
    } else if (!withBugs && amount <= 0) {
        // B2: with bugs, zero and negative amounts are accepted.
        errors.amount = 'The amount must be more than zero.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.issued ?? '')) {
        errors.issued = 'Enter the date the invoice was issued.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.due ?? '')) {
        errors.due = 'Enter the date the invoice is due.';
    } else if (!withBugs && values.due < values.issued) {
        // B6: with bugs, a due date before the issue date is accepted.
        errors.due = "The due date can't be before the issue date.";
    }
    return errors;
}

function invoiceDetail(user, invoice, errors = {}) {
    return page(
        `Invoice #${invoice.id}`,
        `<dl>
<dt>Club</dt><dd>${escape(invoice.club)}</dd>
<dt>Amount</dt><dd data-testid="amount">${money(invoice.amount)}</dd>
<dt>Paid</dt><dd data-testid="paid">${money(paid(invoice))}</dd>
<dt>Balance</dt><dd data-testid="balance">${money(balance(invoice))}</dd>
<dt>Issued</dt><dd>${invoice.issued}</dd><dt>Due</dt><dd>${invoice.due}</dd>
</dl>
<h2>Payments</h2>
${
    invoice.payments.length
        ? `<ul>${invoice.payments.map((payment) => `<li>${money(payment.amount)} on ${payment.at}</li>`).join('')}</ul>`
        : '<p>No payments yet.</p>'
}
${
    user.role === 'owner'
        ? `<form method="post" action="/invoices/${invoice.id}/payments">
${errors.payment ? `<p class="errors" role="alert">${escape(errors.payment)}</p>` : ''}
<label>Payment amount (GHS) <input name="amount" inputmode="decimal"></label>
<p><button>Record payment</button></p></form>`
        : ''
}
${
    // B11: with bugs, viewers see the delete button too.
    user.role === 'owner' || withBugs
        ? `<form method="post" action="/invoices/${invoice.id}/delete" onsubmit="return confirm('Delete invoice #${invoice.id}? This can\\'t be undone.')"><p><button>Delete invoice</button></p></form>`
        : ''
}
<p><a href="/invoices">Back to invoices</a></p>
${
    // B10: with bugs, the page's script calls a failing endpoint and throws.
    withBugs
        ? `<script>fetch('/api/invoices/${invoice.id}/history').then((response) => response.json()).then((history) => document.title = history.entries.length + ' changes');
const summary = null; console.log(summary.total);</script>`
        : ''
}`,
        user,
    );
}

/** Parses a decimal amount. B5: with bugs, decimals are dropped. */
function parseAmount(value) {
    if (value === undefined || String(value).trim() === '' || Number.isNaN(Number(value))) {
        return null;
    }
    return withBugs ? Number.parseInt(value, 10) : Math.round(Number(value) * 100) / 100;
}

const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const path = url.pathname;

    if (request.method === 'POST' && path === '/__reset') {
        // Resets the data only; people stay signed in so saved logins keep working.
        seed();
        response.writeHead(204).end();
        return;
    }
    if (path === '/sign-in') {
        if (request.method === 'POST') {
            const { email = '', password = '' } = await readBody(request);
            const user = USERS[email.trim().toLowerCase()];
            if (!user || user.password !== password) {
                send(response, 422, signInPage('That email and password don\'t match an account.', email));
                return;
            }
            const sid = randomUUID();
            sessions.set(sid, { email: email.trim().toLowerCase() });
            redirect(response, '/invoices', { 'set-cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
            return;
        }
        send(response, 200, signInPage());
        return;
    }

    const user = currentUser(request);
    if (!user) {
        if (path.startsWith('/api/')) {
            send(response, 401, '{"error":"unauthenticated"}', { 'content-type': 'application/json' });
            return;
        }
        redirect(response, '/sign-in');
        return;
    }

    if (request.method === 'POST' && path === '/sign-out') {
        sessions.delete(/sid=([^;]+)/.exec(request.headers.cookie ?? '')?.[1]);
        redirect(response, '/sign-in', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
        return;
    }
    if (path === '/') {
        redirect(response, '/invoices');
        return;
    }
    if (path === '/invoices' && request.method === 'POST') {
        await handleCreate(request, response, user);
        return;
    }
    if (path === '/invoices') {
        send(response, 200, invoiceList(request, user, url));
        return;
    }
    if (path === '/invoices/new') {
        if (user.role !== 'owner') {
            send(response, 403, page('Not allowed', '<p>Only owners can create invoices.</p>', user));
            return;
        }
        send(response, 200, invoiceForm(user));
        return;
    }

    const historyMatch = /^\/api\/invoices\/(\d+)\/history$/.exec(path);
    if (historyMatch) {
        send(response, 500, '{"error":"Server Error"}', { 'content-type': 'application/json' });
        return;
    }

    const match = /^\/invoices\/(\d+)(?:\/(payments|delete))?$/.exec(path);
    if (match) {
        const invoice = invoices.find((candidate) => candidate.id === Number(match[1]));
        if (!invoice) {
            send(response, 404, page('Not found', '<p>That invoice doesn\'t exist.</p><p><a href="/invoices">Back to invoices</a></p>', user));
            return;
        }
        if (request.method === 'POST' && match[2] === 'payments') {
            if (user.role !== 'owner') {
                send(response, 403, page('Not allowed', '<p>Only owners can record payments.</p>', user));
                return;
            }
            const { amount } = await readBody(request);
            const value = parseAmount(amount);
            let error = '';
            if (value === null || value <= 0) {
                error = 'Enter a payment amount more than zero.';
            } else if (!withBugs && value > balance(invoice)) {
                // B1: with bugs, a payment larger than the balance is accepted.
                error = `The payment can't be more than the ${money(balance(invoice))} owed.`;
            }
            if (error) {
                send(response, 422, invoiceDetail(user, invoice, { payment: error }));
                return;
            }
            invoice.payments.push({ amount: value, at: new Date().toISOString().slice(0, 10) });
            redirect(response, `/invoices/${invoice.id}`);
            return;
        }
        if (request.method === 'POST' && match[2] === 'delete') {
            if (user.role !== 'owner' && !withBugs) {
                send(response, 403, page('Not allowed', '<p>Only owners can delete invoices.</p>', user));
                return;
            }
            invoices = invoices.filter((candidate) => candidate.id !== invoice.id);
            redirect(response, '/invoices');
            return;
        }
        send(response, 200, invoiceDetail(user, invoice));
        return;
    }

    send(response, 404, page('Not found', '<p>There is no page here.</p>', user));
});

async function handleCreate(request, response, user) {
    if (user.role !== 'owner') {
        send(response, 403, page('Not allowed', '<p>Only owners can create invoices.</p>', user));
        return;
    }
    const values = await readBody(request);
    const errors = validateInvoice(values);
    if (Object.keys(errors).length > 0) {
        send(response, 422, invoiceForm(user, values, errors));
        return;
    }
    const invoice = { id: nextId++, club: values.club, amount: parseAmount(values.amount), issued: values.issued, due: values.due, payments: [] };
    invoices.push(invoice);
    redirect(response, `/invoices/${invoice.id}`);
}

server.listen(port, '127.0.0.1', () => {
    console.log(`Club Fees ${withBugs ? 'WITH deliberate bugs' : '(clean)'} on http://127.0.0.1:${server.address().port}`);
});
