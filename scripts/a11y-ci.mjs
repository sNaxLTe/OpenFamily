#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(process.env.CLIENT_DIST || path.join(ROOT, 'client', 'dist'));
const REPORT = path.resolve(process.env.A11Y_REPORT || path.join(DIST, 'a11y-report.json'));
const AXE_PATH = process.env.AXE_PATH || require.resolve('axe-core/axe.min.js');
const REPORT_ONLY = process.env.A11Y_REPORT_ONLY === '1';
const ROUTES = [
    ['dashboard', '/'], ['my-day', '/my-day'], ['shopping', '/shopping'], ['tasks', '/tasks'],
    ['recurrences', '/recurrentes'], ['lists', '/lists'], ['list-detail', '/lists/ls1'],
    ['posts', '/posts'], ['rewards', '/rewards'], ['calendar', '/calendar'], ['planning', '/planning'],
    ['recipes', '/recipes'], ['meal-planning', '/meal-planning'], ['pantry', '/pantry'],
    ['budget', '/budget'], ['family', '/family'], ['settings', '/settings'], ['more', '/more'],
    ['integrations', '/integrations'], ['join', '/join'], ['kiosk', '/kiosk'],
];
const VIEWPORTS = (process.env.A11Y_VIEWPORTS || '390x844,1280x900').split(',').map((value) => {
    const [width, height] = value.split('x').map(Number);
    return { name: value, width, height };
});
const THEMES = (process.env.A11Y_THEMES || 'light').split(',').map((value) => value.trim());
if (THEMES.some((theme) => theme !== 'light' && theme !== 'dark')) {
    throw new Error('A11Y_THEMES must be a comma-separated subset of: light,dark');
}
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

const startStaticServer = async () => {
    const server = http.createServer((req, res) => {
        try {
            const pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
            let absolute = path.resolve(DIST, `.${pathname}`);
            if (absolute !== DIST && !absolute.startsWith(`${DIST}${path.sep}`)) {
                res.writeHead(403).end('Forbidden');
                return;
            }
            if (!fs.existsSync(absolute) || fs.statSync(absolute).isDirectory()) {
                absolute = path.extname(pathname) ? absolute : path.join(DIST, 'index.html');
            }
            if (!fs.existsSync(absolute)) {
                res.writeHead(404).end('Not found');
                return;
            }
            res.writeHead(200, { 'Content-Type': MIME[path.extname(absolute)] || 'application/octet-stream' });
            fs.createReadStream(absolute).pipe(res);
        } catch {
            res.writeHead(400).end('Bad request');
        }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    return { server, base: `http://127.0.0.1:${address.port}` };
};

const simplify = (violations) => violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.length,
    samples: violation.nodes.slice(0, 20).map((node) => ({
        target: node.target,
        summary: (node.failureSummary || '').slice(0, 600),
        html: (node.html || '').slice(0, 400),
    })),
}));

const { server, base } = await startStaticServer();
let browser;
const results = [];
try {
    browser = await chromium.launch({
        executablePath: process.env.CHROME_PATH || undefined,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    for (const theme of THEMES) {
        for (const viewport of VIEWPORTS) {
            const context = await browser.newContext({
                viewport: { width: viewport.width, height: viewport.height },
                locale: 'fr-FR',
                timezoneId: 'Europe/Paris',
                colorScheme: theme,
                serviceWorkers: 'block',
                reducedMotion: 'reduce',
            });
            // ThemeContext reads this key before the first render. Setting it
            // in an init script avoids auditing a light flash then a dark tree.
            await context.addInitScript((selectedTheme) => {
                localStorage.setItem('theme', selectedTheme);
            }, theme);
            for (const [route, routePath] of ROUTES) {
                const page = await context.newPage();
                const pageErrors = [];
                page.on('pageerror', (error) => pageErrors.push(String(error)));
                try {
                    await page.goto(`${base}/#${routePath}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
                    await page.waitForTimeout(Number(process.env.A11Y_SETTLE_MS || 1800));
                    await page.evaluate(() => {
                        const header = document.querySelector('.app-header');
                        const banner = header?.previousElementSibling;
                        if (banner && (banner.textContent || '').includes('Mode démo')) banner.remove();
                    });
                    await page.addScriptTag({ path: AXE_PATH });
                    const violations = await page.evaluate(async () => {
                        const result = await window.axe.run(document, { resultTypes: ['violations'] });
                        return result.violations;
                    });
                    results.push({ theme, viewport: viewport.name, route, path: routePath, pageErrors, violations: simplify(violations) });
                } catch (error) {
                    results.push({ theme, viewport: viewport.name, route, path: routePath, pageErrors, fatal: String(error), violations: [] });
                } finally {
                    await page.close();
                }
            }
            await context.close();
        }
    }
} finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

const ruleTotals = new Map();
for (const result of results) {
    for (const violation of result.violations) {
        const current = ruleTotals.get(violation.id) || { id: violation.id, impact: violation.impact, nodes: 0, views: 0 };
        current.nodes += violation.nodes;
        current.views += 1;
        ruleTotals.set(violation.id, current);
    }
}
const summary = {
    base,
    dist: DIST,
    reportOnly: REPORT_ONLY,
    themes: THEMES,
    views: results.length,
    fatal: results.filter((result) => result.fatal).length,
    pageErrors: results.reduce((total, result) => total + result.pageErrors.length, 0),
    violationNodes: results.reduce((total, result) => total + result.violations.reduce((sum, violation) => sum + violation.nodes, 0), 0),
    rules: [...ruleTotals.values()].sort((a, b) => b.nodes - a.nodes),
};
fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Report: ${REPORT}`);
if (summary.fatal > 0 || summary.pageErrors > 0 || (!REPORT_ONLY && summary.violationNodes > 0)) {
    process.exitCode = 1;
}
