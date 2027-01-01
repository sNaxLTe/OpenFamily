#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const round = (value) => Math.round(value * 100) / 100;

const listFiles = (directory) => {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const absolute = path.join(directory, entry.name);
        return entry.isDirectory() ? listFiles(absolute) : [absolute];
    });
};

const assetMetrics = (absolute, distDir) => {
    const content = fs.readFileSync(absolute);
    return {
        file: path.relative(distDir, absolute).split(path.sep).join('/'),
        bytes: content.length,
        gzipBytes: zlib.gzipSync(content, { level: 9 }).length,
    };
};

const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);

const initialAssetNames = (distDir) => {
    const htmlPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(htmlPath)) return [];
    const html = fs.readFileSync(htmlPath, 'utf8');
    return [...new Set([...html.matchAll(/(?:src|href)="([^"]+)"/g)]
        .map((match) => match[1])
        .map((value) => {
            // Vite may publish under a base such as /OpenFamily/demo/. Only
            // same-origin references count, and the base path is not part of
            // the asset name relative to dist.
            if (/^(?:https?:)?\/\//.test(value)) return null;
            const marker = value.lastIndexOf('/assets/');
            if (marker >= 0) return value.slice(marker + 1);
            return value.startsWith('assets/') ? value : null;
        })
        .filter((value) => value !== null))];
};

export function buildBundleReport(distDir) {
    const absoluteDist = path.resolve(distDir);
    const assets = listFiles(path.join(absoluteDist, 'assets'))
        .filter((file) => /\.(?:js|css)$/i.test(file))
        .map((file) => assetMetrics(file, absoluteDist))
        .sort((a, b) => a.file.localeCompare(b.file));
    const initialNames = new Set(initialAssetNames(absoluteDist));
    const initial = assets.filter((asset) => initialNames.has(asset.file));
    const byKind = (extension) => assets.filter((asset) => asset.file.endsWith(extension));

    return {
        generatedAt: new Date().toISOString(),
        distDir: absoluteDist,
        assets,
        initialAssets: initial.map((asset) => asset.file),
        totals: {
            assets: assets.length,
            bytes: sum(assets, 'bytes'),
            gzipBytes: sum(assets, 'gzipBytes'),
            initialAssets: initial.length,
            initialBytes: sum(initial, 'bytes'),
            initialGzipBytes: sum(initial, 'gzipBytes'),
            jsBytes: sum(byKind('.js'), 'bytes'),
            jsGzipBytes: sum(byKind('.js'), 'gzipBytes'),
            cssBytes: sum(byKind('.css'), 'bytes'),
            cssGzipBytes: sum(byKind('.css'), 'gzipBytes'),
        },
    };
}

export function compareBundleReports(baseline, current) {
    const keys = ['bytes', 'gzipBytes', 'initialBytes', 'initialGzipBytes', 'jsBytes', 'jsGzipBytes'];
    return Object.fromEntries(keys.map((key) => {
        const before = baseline.totals[key] ?? 0;
        const after = current.totals[key] ?? 0;
        return [key, {
            before,
            after,
            delta: after - before,
            deltaPercent: before === 0 ? null : round((after - before) / before * 100),
        }];
    }));
}

export function formatBundleMarkdown(report, comparison = null) {
    const { totals } = report;
    const lines = [
        '# Bundle report',
        '',
        `| Measure | Raw KiB | Gzip KiB |`,
        `| --- | ---: | ---: |`,
        `| Initial referenced assets | ${round(totals.initialBytes / 1024)} | ${round(totals.initialGzipBytes / 1024)} |`,
        `| All JS assets | ${round(totals.jsBytes / 1024)} | ${round(totals.jsGzipBytes / 1024)} |`,
        `| All CSS assets | ${round(totals.cssBytes / 1024)} | ${round(totals.cssGzipBytes / 1024)} |`,
        `| All JS + CSS assets | ${round(totals.bytes / 1024)} | ${round(totals.gzipBytes / 1024)} |`,
        '',
        `Initial assets: ${totals.initialAssets}; all JS/CSS assets: ${totals.assets}.`,
    ];
    if (comparison) {
        lines.push('', '## Delta vs baseline', '', '| Measure | Before gzip KiB | After gzip KiB | Delta |', '| --- | ---: | ---: | ---: |');
        for (const key of ['initialGzipBytes', 'jsGzipBytes', 'gzipBytes']) {
            const item = comparison[key];
            lines.push(`| ${key} | ${round(item.before / 1024)} | ${round(item.after / 1024)} | ${round(item.delta / 1024)} (${item.deltaPercent ?? 'n/a'}%) |`);
        }
    }
    lines.push('', '## Assets', '', '| File | Raw KiB | Gzip KiB |', '| --- | ---: | ---: |');
    for (const asset of report.assets) {
        lines.push(`| ${asset.file} | ${round(asset.bytes / 1024)} | ${round(asset.gzipBytes / 1024)} |`);
    }
    return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const args = process.argv.slice(2);
    const valueAfter = (flag, fallback) => {
        const index = args.indexOf(flag);
        return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
    };
    const distDir = path.resolve(valueAfter('--dist', path.join(ROOT, 'client', 'dist')));
    const output = path.resolve(valueAfter('--json', path.join(distDir, 'bundle-report.json')));
    const baselinePath = valueAfter('--baseline', null);
    const markdownPath = valueAfter('--markdown', null);
    const report = buildBundleReport(distDir);
    const comparison = baselinePath
        ? compareBundleReports(JSON.parse(fs.readFileSync(path.resolve(baselinePath), 'utf8')), report)
        : null;
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify({ ...report, comparison }, null, 2));
    const markdown = formatBundleMarkdown(report, comparison);
    if (markdownPath) fs.writeFileSync(path.resolve(markdownPath), markdown);
    console.log(markdown);
    console.log(`\nJSON: ${output}`);
}
