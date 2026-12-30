const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const { unpackZip } = require('./helpers/archives');
function getZipEntryNames(buffer) {
    return [...unpackZip(buffer).keys()];
}

test('Bulk ZIP keeps every file and preserves filenames by default', async ({ page }, testInfo) => {
    const makeSvg = (color) => Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="${color}"/></svg>`
    );
    const inputDirectory = testInfo.outputPath('bulk-input');
    fs.mkdirSync(`${inputDirectory}/a`, { recursive: true });
    fs.mkdirSync(`${inputDirectory}/b`, { recursive: true });
    fs.writeFileSync(`${inputDirectory}/a/shared.svg`, makeSvg('#ff0000'));
    fs.writeFileSync(`${inputDirectory}/b/shared.svg`, makeSvg('#00ff00'));
    fs.writeFileSync(`${inputDirectory}/unique.svg`, makeSvg('#0000ff'));

    await page.goto('/3d-obj');
    await page.locator('.segmented-control-tab[data-tab="bulk"]').click();

    await expect(page.locator('#bulk-keep-names')).toBeChecked();
    await expect(page.locator('#bulk-settings')).toBeHidden();
    await expect(page.locator('#bulk-download-btn')).toBeHidden();

    await page.locator('#bulk-folder-input').setInputFiles(inputDirectory);

    await expect(page.locator('#bulk-preview-count')).toHaveText('3');
    await expect(page.locator('#bulk-export-count')).toHaveText('3 images in this ZIP');
    await expect(page.locator('#bulk-settings > summary')).toBeVisible();
    await expect(page.locator('.bulk-format-tabs')).toBeHidden();
    await expect(page.locator('#bulk-download-btn')).toBeEnabled();
    await expect(page.locator('.bulk-details #bulk-total-saved-percent')).toContainText('%');
    await expect(page.locator('#bulk-preview-list .bulk-result-row')).toHaveCount(3);
    await expect(page.locator('#bulk-preview-list')).toContainText('shared.png');
    await expect(page.locator('#bulk-preview-list')).toContainText('shared_2.png');
    await expect(page.locator('#bulk-preview-list')).toContainText('unique.png');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#bulk-download-btn').click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    const zipEntries = getZipEntryNames(fs.readFileSync(downloadPath));

    expect(zipEntries).toEqual(['shared.png', 'shared_2.png', 'unique.png']);
    await expect(page.locator('#bulk-choice')).toContainText('ZIP ready');
    await expect(page.locator('#bulk-export-count')).toHaveText('3 images in this ZIP');
});

test('single-file Bulk ZIP uses the original filename instead of the folder name', async ({ page }, testInfo) => {
    const inputDirectory = testInfo.outputPath('folder-name-must-not-win');
    fs.mkdirSync(inputDirectory, { recursive: true });
    fs.writeFileSync(
        `${inputDirectory}/original-photo.svg`,
        '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#ff00ff"/></svg>'
    );

    await page.goto('/3d-obj');
    await page.locator('.segmented-control-tab[data-tab="bulk"]').click();
    await page.locator('#bulk-folder-input').setInputFiles(inputDirectory);

    await expect(page.locator('#bulk-keep-names')).toBeChecked();
    await expect(page.locator('#bulk-preview-list')).toContainText('original-photo.png');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#bulk-download-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('original-photo.zip');

    const downloadPath = await download.path();
    expect(getZipEntryNames(fs.readFileSync(downloadPath))).toEqual(['original-photo.png']);
});

test('25% resize preserves a Korean source filename', async ({ page }, testInfo) => {
    const inputDirectory = testInfo.outputPath('20260802 ODPC Headshot');
    fs.mkdirSync(inputDirectory, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'favicon.jpg'), `${inputDirectory}/김경환 장로.JPG`);

    await page.goto('/3d-obj');
    await page.locator('.segmented-control-tab[data-tab="bulk"]').click();
    await page.locator('#bulk-folder-input').setInputFiles(inputDirectory);
    await page.locator('.bulk-resize-chip[data-scale="25"]').click();

    await expect(page.locator('#bulk-preview-scale')).toHaveText('25%');
    await expect(page.locator('#bulk-preview-list')).toContainText('김경환 장로.png');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#bulk-download-btn').click();
    const download = await downloadPromise;
    // macOS WebKit reports a decomposed filename, even for an NFC download attribute.
    expect(download.suggestedFilename().normalize('NFC')).toBe('김경환 장로.zip');

    const downloadPath = await download.path();
    const bytes = fs.readFileSync(downloadPath);
    expect(getZipEntryNames(bytes)).toEqual(['김경환 장로.png']);
    // UTF-8 names need bit 11 in both the local header and the directory.
    const central = bytes.readUInt32LE(bytes.length - 6);
    expect(bytes.readUInt16LE(6) & 0x800).toBe(0x800);
    expect(bytes.readUInt16LE(central + 8) & 0x800).toBe(0x800);
});

test('a blocked automatic download leaves a real ZIP link until an edit', async ({ page }) => {
    // Simulate a browser that requires a direct tap after asynchronous work.
    await page.addInitScript(() => {
        document.addEventListener('click', event => {
            if (!event.isTrusted && event.target.closest('a[download]')) event.preventDefault();
        }, true);
        // Also exercise the local WebP encoder on browsers with native support.
        const original = HTMLCanvasElement.prototype.toDataURL;
        HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
            return original.call(this, type === 'image/webp' ? 'image/png' : type, quality);
        };
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/bulk');
    await page.locator('#try-image').click();
    await page.locator('#bulk-settings > summary').click();
    await page.locator('.bulk-format-tab[data-format="webp"]').click();
    const save = page.locator('#bulk-download-btn');
    const link = page.getByRole('link', { name: 'Download ZIP again' });
    const downloads = [];
    page.on('download', download => downloads.push(download));
    await save.click();
    await expect(link).toBeVisible();
    await expect(page.locator('#bulk-choice')).toContainText('ZIP ready');
    expect(downloads).toHaveLength(0);
    const href = await link.getAttribute('href');
    await page.locator('#bulk-next').click();
    await expect(link).toHaveAttribute('href', href);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const files = unpackZip(fs.readFileSync(await download.path()));
    expect(files.size).toBe(2);
    for (const [name, bytes] of files) {
        expect(name).toMatch(/\.webp$/);
        expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
    }
    await page.locator('.bulk-resize-chip[data-scale="50"]').click();
    await expect(link).toHaveCount(0);
    await expect(save).toBeEnabled();
    await expect(page.locator('#bulk-choice')).toContainText('50% of original size');
    expect(downloads).toHaveLength(1);
});

test('early folder import is retained and a collapsed invalid scale can be corrected', async ({ page }, testInfo) => {
    const dir = testInfo.outputPath('early-folder');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'favicon.jpg'), dir + '/good.jpg');
    fs.writeFileSync(dir + '/broken.jpg', 'not an image');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/app-version.json?**', async route => {
        await gate;
        await route.continue();
    });
    await page.goto('/bulk', { waitUntil: 'domcontentloaded' });
    await page.locator('#bulk-folder-input').setInputFiles(dir);
    release();
    const check = page.locator('#bulk-check');
    await expect(check).toContainText('broken.jpg');
    await page.locator('#bulk-settings > summary').click();
    await page.locator('#bulk-resize-custom').fill('0');
    await page.locator('#bulk-settings > summary').click();
    await page.locator('#bulk-download-btn').click();
    await expect(page.locator('#bulk-resize-custom')).toBeVisible();
    await expect(check).toContainText('1 to 500');
    await page.locator('.bulk-resize-chip[data-scale="25"]').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bulk-download-btn').click()]);
    expect(getZipEntryNames(fs.readFileSync(await download.path()))).toEqual(['good.png']);
    await expect(check).toContainText('broken.jpg');
});

test('a failed conversion is named next to the ZIP and can be retried without reselecting', async ({ page }) => {
    await page.goto('/bulk');
    await page.getByRole('button', { name: 'Choose photos' }).waitFor();
    const makeFile = (name, width) => ({
        name, mimeType: 'image/svg+xml',
        buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="8"><rect width="8" height="8"/></svg>`)
    });
    await page.locator('#bulk-files-input').setInputFiles([makeFile('left.svg', 16), makeFile('right.svg', 24)]);
    await expect(page.locator('#bulk-export-count')).toContainText('2 images');
    await page.evaluate(() => {
        const encode = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
            if (this.width === 24 && document.getElementById('tab-bulk').inert) {
                HTMLCanvasElement.prototype.toBlob = encode;
                callback(null);
                return;
            }
            return encode.call(this, callback, ...rest);
        };
    });
    const [partial] = await Promise.all([page.waitForEvent('download'), page.locator('#bulk-download-btn').click()]);
    expect(getZipEntryNames(fs.readFileSync(await partial.path()))).toEqual(['left.png']);
    await expect(page.locator('#bulk-check')).toContainText('right.svg');
    await expect(page.locator('#bulk-export-count')).toContainText('1 image');
    const [retry] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Retry all photos' }).click()]);
    expect(getZipEntryNames(fs.readFileSync(await retry.path()))).toEqual(['left.png', 'right.png']);
    await expect(page.locator('#bulk-check')).not.toContainText('right.svg');
    await expect(page.locator('#bulk-export-count')).toContainText('2 images');
});
