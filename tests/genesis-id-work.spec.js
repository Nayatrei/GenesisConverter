const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { PDFDocument, StandardFonts } = require('pdf-lib');

// Genesis ID connection reloads the Editor. These specs cover keeping the user's
// input files across that round trip, or warning before leaving.
const identityOrigin = 'https://id.genesisframeworks.com';
const logoPng = path.resolve(__dirname, '..', 'genesis-logo.png');
const confirmTitle = 'Connecting Genesis ID reloads this page.';
const restoreFailed = 'Files you added could not be restored. Please add them again.';
const workMarker = 'genesis:id:work-used:v1';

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

// Runs `operate(store)` against the Editor origin's saved-work store, also
// while the tab is on the portal (through a probe page on the app origin).
async function onWorkStore(page, operate, arg = null) {
    if (new URL(page.url()).hostname !== '127.0.0.1') {
        const probe = await page.context().newPage();
        try {
            await probe.goto('/robots.txt');
            return await onWorkStore(probe, operate, arg);
        } finally {
            await probe.close();
        }
    }
    return page.evaluate(({ source, arg }) => new Promise((resolve, reject) => {
        // eslint-disable-next-line no-new-func
        const run = new Function('store', 'arg', `return (${source})(store, arg);`);
        const request = indexedDB.open('genesis-id-work', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('entries');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction('entries', 'readwrite');
            let result;
            Promise.resolve(run(transaction.objectStore('entries'), arg)).then((value) => { result = value; }, reject);
            transaction.oncomplete = () => {
                db.close();
                resolve(result);
            };
        };
    }), { source: operate.toString(), arg });
}

function workKeys(page) {
    return onWorkStore(page, (store) => new Promise((resolve) => {
        const keys = store.getAllKeys();
        keys.onsuccess = () => resolve(keys.result);
    }));
}

// What is stored in the clear for each entry.
function workRecords(page) {
    return onWorkStore(page, (store) => new Promise((resolve) => {
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result.map((record) => {
            const firstFile = record.files?.[0]?.ciphertext;
            return {
                fields: Object.keys(record).sort(),
                schemaVersion: record.schemaVersion,
                clearText: JSON.stringify(record, (key, value) => (value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? undefined : value)),
                firstBytes: firstFile ? [...new Uint8Array(firstFile.slice(0, 8))] : [],
                hasBlob: Object.values(record).some((value) => value instanceof Blob)
                    || (record.files || []).some((file) => file instanceof Blob)
            };
        }));
    }));
}

function ageWork(page, minutes) {
    return onWorkStore(page, (store, ageMinutes) => new Promise((resolve) => {
        const request = store.openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve();
                return;
            }
            cursor.update({ ...cursor.value, createdAt: Date.now() - ageMinutes * 60 * 1000 });
            cursor.continue();
        };
    }), minutes);
}

async function expectRasterLoaded(page) {
    await expect(page.locator('#raster-content')).toBeVisible();
    await expect(page.locator('#status-text')).toContainText('genesis-logo.png loaded.');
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
    const keys = await workKeys(page);
    expect(keys).toHaveLength(1);
    // The entry is named by a random id, not the OAuth state, and holds only
    // AES-GCM ciphertext: no file name, type or PNG bytes in the clear.
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(keys[0]).not.toBe(state);
    const [record] = await workRecords(page);
    expect(record.fields).toEqual(['createdAt', 'files', 'manifest', 'schemaVersion']);
    expect(record.schemaVersion).toBe(2);
    expect(record.hasBlob).toBe(false);
    expect(record.clearText).not.toContain('genesis-logo');
    expect(record.clearText).not.toContain('image/png');
    expect(record.firstBytes).not.toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
    expect(await workKeys(page)).toHaveLength(1);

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

test('a failed code exchange gives the files back through "Back to Genesis Editor"', async ({ page }) => {
    await routeIdentity(page);
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        status: 503, contentType: 'application/json', body: '{}'
    }));
    await loadRasterImage(page);
    const state = await connect(page);
    expect(await workKeys(page)).toHaveLength(1);

    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${state}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to Genesis Editor' }).click();
    await page.waitForURL((url) => url.pathname === '/raster');
    await expectRasterLoaded(page);
    await expect.poll(() => workKeys(page)).toEqual([]);
});

test('"Try again" after a failed exchange carries the same files into the new attempt', async ({ page }) => {
    await routeIdentity(page);
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'CODE_EXPIRED' } })
    }));
    await loadRasterImage(page);
    const firstState = await connect(page);
    const [entry] = await workKeys(page);

    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${firstState}`);
    await page.getByRole('button', { name: 'Try again' }).click();
    // The Editor page starts a new attempt by itself and reuses the encrypted entry.
    await page.waitForURL((url) => url.origin === identityOrigin);
    const secondState = new URL(page.url()).searchParams.get('state');
    expect(secondState).not.toBe(firstState);
    expect(await workKeys(page)).toEqual([entry]);

    await page.goto(`/auth/callback/?error=access_denied&state=${secondState}`);
    await page.waitForURL((url) => url.pathname === '/raster');
    await expectRasterLoaded(page);
    await expect.poll(() => workKeys(page)).toEqual([]);
});

test('a callback whose state does not match deletes the stored files', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    await connect(page);
    expect(await workKeys(page)).toHaveLength(1);

    await page.goto(`/auth/callback/?error=access_denied&state=${'x'.repeat(43)}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    expect(await workKeys(page)).toEqual([]);
    await page.getByRole('link', { name: 'Back to Genesis Editor' }).click();
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.locator('#raster-content')).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:restore:v1'))).toBeNull();
});

test('an expired entry reached through the restore signal is reported and removed', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    const state = await connect(page);
    await ageWork(page, 11);

    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.locator('.genesis-id-message')).toHaveText(restoreFailed);
    await expect(page.locator('#raster-content')).toBeHidden();
    await expect.poll(() => workKeys(page)).toEqual([]);
    // One-shot: a later re-render does not bring the notice back.
    await page.evaluate(() => window.GenesisId.mountAll());
    await expect(page.locator('.genesis-id-message')).toHaveCount(0);
});

test('a second Connect deletes the previous attempt\'s entry', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    await connect(page);
    const [first] = await workKeys(page);

    // Leaving the portal by a fresh navigation (not Back) does not restore it.
    await loadRasterImage(page);
    expect(await workKeys(page)).toEqual([first]);
    await connect(page);
    const keys = await workKeys(page);
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toBe(first);
});

test('a page restored from the back/forward cache drops only its own attempt\'s entry', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    await connect(page);
    const [entry] = await workKeys(page);
    const persistedShow = () => page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });

    await page.goto('/pdf');
    await persistedShow();
    await page.waitForTimeout(300);
    expect(await workKeys(page)).toEqual([entry]);

    await page.goto('/raster');
    await persistedShow();
    await expect.poll(() => workKeys(page)).toEqual([]);
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('genesis:id:pending:v1')));
    expect(pending.work).toBeNull();
});

test('saved files older than the pending lifetime are removed on load', async ({ page }) => {
    await page.goto('/');
    await page.evaluate((marker) => new Promise((resolve) => {
        localStorage.setItem(marker, '1');
        const request = indexedDB.open('genesis-id-work', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('entries');
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction('entries', 'readwrite');
            const store = transaction.objectStore('entries');
            const sealed = { iv: new Uint8Array(12), ciphertext: new ArrayBuffer(16) };
            const record = (createdAt) => ({ schemaVersion: 2, createdAt, manifest: sealed, files: [sealed] });
            store.put(record(Date.now() - 11 * 60 * 1000), 'stale-key');
            store.put(record(Date.now()), 'fresh-key');
            // An unencrypted record from an older build is removed even when fresh.
            store.put({ schemaVersion: 1, createdAt: Date.now(), entries: [] }, 'legacy-key');
            transaction.oncomplete = () => { db.close(); resolve(); };
        };
    }), workMarker);
    await page.reload();
    await expect.poll(() => workKeys(page)).toEqual(['fresh-key']);
});

test('a browser that never stored work does not create the work database', async ({ page }) => {
    await page.goto('/raster');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await page.reload();
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await page.waitForTimeout(300);
    const names = await page.evaluate(async () => (await indexedDB.databases()).map((database) => database.name));
    expect(names).not.toContain('genesis-id-work');
    expect(await page.evaluate((marker) => localStorage.getItem(marker), workMarker)).toBeNull();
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
    expect(pending.work).toBeNull();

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

test('work only kept in memory asks before leaving, even when the files are saved', async ({ page }) => {
    await routeIdentity(page);
    await loadRasterImage(page);
    await page.locator('#raster-rotate-cw').click();
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    const dialog = page.getByRole('dialog', { name: confirmTitle });
    await expect(dialog).toContainText('Your files will be restored, but unsaved edits will be lost.');
    await dialog.getByRole('button', { name: 'Stay' }).click();
    expect(new URL(page.url()).pathname).toBe('/raster');
    // Staying removes the copy that was saved for the round trip.
    await expect.poll(() => workKeys(page)).toEqual([]);

    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    const state = new URL(page.url()).searchParams.get('state');
    expect(await workKeys(page)).toHaveLength(1);
    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/raster');
    await expectRasterLoaded(page);
});

test('PDF page choices count as unsaved edits', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/pdf');
    await page.locator('#pdf-file-input').setInputFiles([
        { name: 'alpha.pdf', mimeType: 'application/pdf', buffer: await buildPdf('Alpha') }
    ]);
    await expect(page.locator('.pdf-file-row[data-status="ready"]')).toHaveCount(1);
    await page.evaluate(() => { window.__GENESIS_APP_STATE__.pdf.files[0].pageRotations = { 0: 90 }; });
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await expect(page.getByRole('dialog', { name: confirmTitle }))
        .toContainText('Your files will be restored, but unsaved edits will be lost.');
    await page.getByRole('button', { name: 'Stay' }).click();
    await expect.poll(() => workKeys(page)).toEqual([]);
});

test('without WebCrypto nothing is stored and the user is asked first', async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(SubtleCrypto.prototype, 'generateKey', { value: undefined, configurable: true });
    });
    await routeIdentity(page);
    await loadRasterImage(page);
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    const dialog = page.getByRole('dialog', { name: confirmTitle });
    await expect(dialog).toContainText('Files you added will need to be added again.');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    expect(await workKeys(page)).toEqual([]);
});

test('an image loaded from a URL comes back after a cancelled sign-in', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/raster');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    await page.locator('#url-input').fill(new URL('/genesis-logo.png', page.url()).toString());
    await page.locator('#load-url-btn').click();
    await expect(page.locator('#raster-content')).toBeVisible();
    const state = await connect(page);
    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/raster');
    await expect(page.locator('#raster-content')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__GENESIS_APP_STATE__.originalImageUrl)).toBe('genesis-logo.png');
});

test('/bulk files picked without folder paths keep the "Selected Folder" label', async ({ page }) => {
    await routeIdentity(page);
    await page.goto('/bulk');
    await page.waitForFunction(() => window.__GENESIS_APP_READY__ === true);
    // iOS and plain multi-select deliver files with an empty webkitRelativePath.
    await page.evaluate(async () => {
        const blob = await (await fetch('/genesis-logo.png')).blob();
        const files = ['first.png', 'second.png'].map((name) => new File([blob], name, { type: 'image/png' }));
        const transfer = new DataTransfer();
        files.forEach((file) => transfer.items.add(file));
        const input = document.getElementById('bulk-folder-input');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect.poll(() => page.evaluate(() => window.__GENESIS_APP_STATE__.bulk.files.length)).toBe(2);
    expect(await page.evaluate(() => window.__GENESIS_APP_STATE__.bulk.folderName)).toBe('Selected Folder');

    const state = await connect(page);
    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/bulk');
    await expect.poll(() => page.evaluate(() => window.__GENESIS_APP_STATE__?.bulk.files.length)).toBe(2);
    expect(await page.evaluate(() => window.__GENESIS_APP_STATE__.bulk.folderName)).toBe('Selected Folder');
});
