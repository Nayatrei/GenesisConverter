const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { PDFDocument, StandardFonts } = require('pdf-lib');

// Genesis ID connection reloads the Editor. These specs cover keeping the user's
// input files across that round trip, or warning before leaving.
const identityOrigin = 'https://id.genesisframeworks.com';
const logoPng = path.resolve(__dirname, '..', 'genesis-logo.png');
const confirmTitle = 'Connecting Genesis ID reloads this page.';

function syntheticToken(uid) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'RS256' })}.${encode({ sub: uid, user_id: uid, exp: 4_000_000_000 })}.synthetic-local-fixture`;
}

async function buildPdf(label) {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc.addPage([400, 300]).drawText(`${label} page`, { x: 24, y: 250, size: 16, font });
    return Buffer.from(await pdfDoc.save());
}

async function routeIdentity(page) {
    // Only local pages load; the authorize page and account APIs are stubbed.
    await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
    });
    await page.route(`${identityOrigin}/login**`, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Genesis ID test authorization</title>'
    }));
}

async function routeSuccessfulExchange(page, uid = 'local-editor-work') {
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ appId: 'genesis-editor', firebaseCustomToken: 'synthetic-custom-token' })
    }));
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
    }));
    await page.route('https://identitytoolkit.googleapis.com/**', (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ idToken: syntheticToken(uid), refreshToken: 'synthetic-refresh', expiresIn: '3600' })
    }));
    await page.route(`${identityOrigin}/api/v1/account/me`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
            profile: { uid, displayName: uid },
            access: { uid, status: 'active', tier: 'plus' },
            credits: { unit: 'microcredit', microcreditsPerSpark: 1_000_000, available: 0, unlimited: false }
        })
    }));
}

async function connect(page) {
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    return new URL(page.url()).searchParams.get('state');
}

// Reads the Editor origin's saved-work keys, also while the tab is on the portal.
async function workKeys(page) {
    if (new URL(page.url()).hostname !== '127.0.0.1') {
        const probe = await page.context().newPage();
        try {
            await probe.goto('/robots.txt');
            return await workKeys(probe);
        } finally {
            await probe.close();
        }
    }
    return page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('genesis-id-work', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('entries');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const keys = db.transaction('entries').objectStore('entries').getAllKeys();
            keys.onsuccess = () => {
                db.close();
                resolve(keys.result);
            };
        };
    }));
}

async function loadRasterImage(page) {
    await page.goto('/raster');
    await page.locator('#file-input').setInputFiles(logoPng);
    await expect(page.locator('#raster-content')).toBeVisible();
    await expect(page.locator('#status-text')).toContainText('genesis-logo.png loaded.');
}

test('Raster keeps its image across a completed Genesis ID sign-in', async ({ page }) => {
    await routeIdentity(page);
    await routeSuccessfulExchange(page);
    await loadRasterImage(page);

    const state = await connect(page);
    expect(await workKeys(page)).toEqual([state]);

    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.getByRole('button', { name: /Genesis ID.*Plus/ })).toBeVisible();
    await expect(page.locator('#raster-content')).toBeVisible();
    await expect(page.locator('#status-text')).toContainText('genesis-logo.png loaded.');
    await expect(page.locator('#source-image')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect.poll(() => workKeys(page)).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:restore:v1'))).toBeNull();
    // Files never enter Web Storage.
    expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }).length)).toBeLessThan(4_000);
});

test('PDF keeps its documents when sign-in is cancelled', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/pdf');
    await page.locator('#pdf-file-input').setInputFiles([
        { name: 'alpha.pdf', mimeType: 'application/pdf', buffer: await buildPdf('Alpha') },
        { name: 'beta.pdf', mimeType: 'application/pdf', buffer: await buildPdf('Beta') }
    ]);
    await expect(page.locator('.pdf-file-row[data-status="ready"]')).toHaveCount(2);

    const state = await connect(page);
    expect(await workKeys(page)).toEqual([state]);

    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/pdf');
    await expect(page.locator('.genesis-id-message')).toHaveText('Sign-in was cancelled.');
    await expect(page.locator('.pdf-file-row[data-status="ready"]')).toHaveCount(2);
    await expect(page.locator('.pdf-file-row').filter({ hasText: 'alpha.pdf' })).toHaveCount(1);
    await expect(page.locator('.pdf-file-row').filter({ hasText: 'beta.pdf' })).toHaveCount(1);
    await expect.poll(() => workKeys(page)).toEqual([]);
});

test('Back from the portal without the page cache restores the saved image', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    // An unload listener keeps this document out of the back/forward cache.
    await page.evaluate(() => window.addEventListener('unload', () => {}));
    await connect(page);
    await page.goBack();
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.locator('#status-text')).toContainText('genesis-logo.png loaded.');
    await expect(page.locator('#raster-content')).toBeVisible();
    await expect.poll(() => workKeys(page)).toEqual([]);
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeEnabled();
});

test('a failed callback deletes the saved files instead of keeping them', async ({ page }) => {
    await routeIdentity(page);
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        status: 400, contentType: 'application/json', body: '{}'
    }));
    await loadRasterImage(page);
    const state = await connect(page);
    expect(await workKeys(page)).toEqual([state]);

    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${state}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    expect(await workKeys(page)).toEqual([]);
    await page.getByRole('link', { name: 'Back to Genesis Editor' }).click();
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.locator('#raster-content')).toBeHidden();
});

test('saved files older than the pending lifetime are removed on load', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => new Promise((resolve) => {
        const request = indexedDB.open('genesis-id-work', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('entries');
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction('entries', 'readwrite');
            const store = transaction.objectStore('entries');
            const file = new File(['stale'], 'stale.png', { type: 'image/png' });
            store.put({ schemaVersion: 1, createdAt: Date.now() - 11 * 60 * 1000, entries: [{ id: 'source-image', files: [file] }] }, 'stale-key');
            store.put({ schemaVersion: 1, createdAt: Date.now(), entries: [{ id: 'source-image', files: [file] }] }, 'fresh-key');
            transaction.oncomplete = () => { db.close(); resolve(); };
        };
    }));
    await page.reload();
    await expect.poll(() => workKeys(page)).toEqual(['fresh-key']);
});

test('work that cannot be kept asks before leaving, and nothing loaded never asks', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/raster');
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);

    // A tool whose work cannot be stored, through the public provider contract.
    await page.evaluate(() => window.GenesisId.registerWorkProvider('test-unsaved', {
        hasWork: () => true,
        snapshot: async () => null,
        restore: () => {}
    }));
    const connectButton = page.getByRole('button', { name: 'Connect Genesis ID' });
    await connectButton.click();
    const dialog = page.getByRole('dialog', { name: confirmTitle });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Files you added will need to be added again.');
    await expect(dialog.getByRole('button', { name: 'Stay' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/raster');
    await expect(connectButton).toBeEnabled();
    await expect(connectButton).toBeFocused();
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:pending:v1'))).toBeNull();

    await connectButton.click();
    await dialog.getByRole('button', { name: 'Stay' }).click();
    expect(new URL(page.url()).pathname).toBe('/raster');

    await connectButton.click();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    await page.goBack();
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('genesis:id:pending:v1')));
    expect(pending.preservedWork).toBe(false);

    // With no work registered and nothing loaded, Connect leaves immediately.
    await page.goto('/raster');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await connect(page);
});

test('files over the preservation limit fall back to the warning', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/pdf');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await page.evaluate(() => window.GenesisId.registerWorkProvider('test-large', {
        hasWork: () => true,
        snapshot: async () => ({ files: [new File([new Uint8Array(51 * 1024 * 1024)], 'large.pdf', { type: 'application/pdf' })] }),
        restore: () => {}
    }));
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await expect(page.getByRole('dialog', { name: confirmTitle })).toBeVisible();
    await page.getByRole('button', { name: 'Stay' }).click();
    expect(await workKeys(page)).toEqual([]);
});

for (const route of ['/3d-obj', '/annotate', '/logo']) {
    test(`${route} restores its source image after a cancelled sign-in`, async ({ page }) => {
        await routeIdentity(page);
        await page.goto(route);
        await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
        // 3D and Logo replace the status line with their trace progress.
        const loadedName = () => page.evaluate(() => (
            document.getElementById('source-image')?.getAttribute('src')?.startsWith('data:image/png;base64,')
                ? window.__GENESIS_APP_STATE__?.originalImageUrl
                : ''
        ));
        await page.locator('#file-input').setInputFiles(logoPng);
        await expect.poll(loadedName).toBe('genesis-logo.png');
        const state = await connect(page);
        await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
        await page.waitForURL((url) => url.pathname === route);
        await expect.poll(loadedName).toBe('genesis-logo.png');
        await expect.poll(() => workKeys(page)).toEqual([]);
    });
}

test('/bulk restores a selected folder with its relative paths', async ({ page }, testInfo) => {
    const folder = testInfo.outputPath('product-shots');
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(logoPng, path.join(folder, 'first.png'));
    fs.copyFileSync(logoPng, path.join(folder, 'second.png'));
    await routeIdentity(page);
    await page.goto('/bulk');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await page.locator('#bulk-folder-input').setInputFiles(folder);
    await expect.poll(() => page.evaluate(() => window.__GENESIS_APP_STATE__.bulk.files.length)).toBe(2);
    const before = await page.evaluate(() => ({
        folder: window.__GENESIS_APP_STATE__.bulk.folderName,
        paths: window.__GENESIS_APP_STATE__.bulk.files.map((entry) => entry.relativePath)
    }));

    const state = await connect(page);
    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/bulk');
    await expect.poll(() => page.evaluate(() => window.__GENESIS_APP_STATE__?.bulk.files.length)).toBe(2);
    expect(await page.evaluate(() => ({
        folder: window.__GENESIS_APP_STATE__.bulk.folderName,
        paths: window.__GENESIS_APP_STATE__.bulk.files.map((entry) => entry.relativePath)
    }))).toEqual(before);
    expect(before.folder).toBe('product-shots');
    await expect.poll(() => workKeys(page)).toEqual([]);
});
