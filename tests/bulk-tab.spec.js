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
    await expect(page.getByRole('button', { name: 'Fixed size' })).toBeEnabled();
    await expect(page.locator('#bulk-download-btn')).toBeHidden();

    await page.locator('#bulk-folder-input').setInputFiles(inputDirectory);

    await expect(page.locator('#bulk-preview-count')).toHaveText('3');
    await expect(page.locator('#bulk-export-count')).toHaveText('3 images in this ZIP');
    await expect(page.locator('.folio-bulk-export #bulk-total-saved-percent')).toContainText('%');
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
    await expect(page.locator('#status-text')).toContainText('Exported 3 image(s)');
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
