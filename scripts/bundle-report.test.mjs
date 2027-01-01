import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildBundleReport, compareBundleReports, formatBundleMarkdown } from './bundle-report.mjs';

const fixture = () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'openfamily-bundle-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), [
        '<html><head>',
        '<link rel="modulepreload" href="/assets/vendor.js">',
        '<link rel="stylesheet" href="/assets/index.css">',
        '</head><body><script type="module" src="/assets/index.js"></script></body></html>',
    ].join(''));
    fs.writeFileSync(path.join(dist, 'assets', 'index.js'), 'console.log("index");\n'.repeat(20));
    fs.writeFileSync(path.join(dist, 'assets', 'vendor.js'), 'console.log("vendor");\n'.repeat(30));
    fs.writeFileSync(path.join(dist, 'assets', 'index.css'), 'body { color: #1c1b1a; }\n'.repeat(10));
    fs.writeFileSync(path.join(dist, 'assets', 'lazy.js'), 'console.log("lazy");\n'.repeat(40));
    return dist;
};

test('buildBundleReport separates initial references from lazy assets and computes gzip', () => {
    const dist = fixture();
    try {
        const report = buildBundleReport(dist);
        assert.equal(report.assets.length, 4);
        assert.deepEqual(new Set(report.initialAssets), new Set(['assets/index.js', 'assets/vendor.js', 'assets/index.css']));
        assert.equal(report.initialAssets.includes('assets/lazy.js'), false);
        assert.equal(report.totals.bytes, report.assets.reduce((sum, asset) => sum + asset.bytes, 0));
        assert.equal(report.totals.gzipBytes, report.assets.reduce((sum, asset) => sum + asset.gzipBytes, 0));
        assert.equal(report.totals.initialBytes, report.assets
            .filter((asset) => asset.file !== 'assets/lazy.js')
            .reduce((sum, asset) => sum + asset.bytes, 0));
        assert.ok(report.assets.every((asset) => asset.gzipBytes > 0));
        assert.match(formatBundleMarkdown(report), /Initial referenced assets/);
    } finally {
        fs.rmSync(dist, { recursive: true, force: true });
    }
});

test('buildBundleReport recognizes a Vite base path and ignores external assets', () => {
    const dist = fixture();
    try {
        fs.writeFileSync(path.join(dist, 'index.html'), [
            '<link rel="modulepreload" href="/OpenFamily/demo/assets/vendor.js">',
            '<link rel="stylesheet" href="./assets/index.css">',
            '<script type="module" src="/OpenFamily/demo/assets/index.js"></script>',
            '<script src="https://cdn.example/assets/ignored.js"></script>',
        ].join(''));
        const report = buildBundleReport(dist);
        assert.deepEqual(new Set(report.initialAssets), new Set([
            'assets/index.js', 'assets/vendor.js', 'assets/index.css',
        ]));
        assert.equal(report.initialAssets.includes('assets/lazy.js'), false);
    } finally {
        fs.rmSync(dist, { recursive: true, force: true });
    }
});

test('compareBundleReports reports absolute and relative deltas', () => {
    const baseline = { totals: { bytes: 1000, gzipBytes: 500, initialBytes: 800, initialGzipBytes: 400, jsBytes: 900, jsGzipBytes: 450 } };
    const current = { totals: { bytes: 750, gzipBytes: 250, initialBytes: 400, initialGzipBytes: 100, jsBytes: 700, jsGzipBytes: 200 } };
    const comparison = compareBundleReports(baseline, current);
    assert.deepEqual(comparison.initialGzipBytes, { before: 400, after: 100, delta: -300, deltaPercent: -75 });
    assert.equal(comparison.gzipBytes.deltaPercent, -50);
    assert.equal(comparison.jsGzipBytes.delta, -250);
});
