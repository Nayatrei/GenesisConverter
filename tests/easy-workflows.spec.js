const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { unpackZip } = require('./helpers/archives');
const { openStudioTool } = require('./helpers/maker-studio');
const { PDFDocument } = require('pdf-lib');

async function save(page, selector) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
    return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

function pngSize(bytes) {
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function firstFile(zip) {
    return unpackZip(zip).values().next().value;
}

test('the photo tool opens without 3D and exports the actual size, including TGA alpha', async ({ page }) => {
    const bundles = [];
    page.on('request', request => {
        if (/\/vendor\/three\/|\/(?:svg-tab|logo-tab|obj-model-plan|export3d|imagetracer_v1\.2\.6)\.js/.test(request.url())) bundles.push(request.url());
    });
    await page.goto('/raster');
    await page.locator('#try-image').click();
    await expect(page.locator('#raster-width')).toHaveValue('800');
    await page.locator('#tab-raster').getByText('Custom percentage', { exact: true }).click();
    await page.locator('#resize-custom').fill('37');
    await expect(page.locator('#raster-height')).toHaveValue('296');
    await page.locator('#raster-width').fill('7000');
    await expect(page.locator('#save-resized-png-btn')).toBeDisabled();
    await page.locator('#raster-width').fill('317');
    expect(pngSize((await save(page, '#save-resized-png-btn')).bytes)).toEqual([317, 317]);
    for (const bits of [32, 24]) {
        await page.locator('#preserve-alpha-png').setChecked(bits === 32);
        const { bytes } = await save(page, '#save-resized-tga-btn');
        expect(bytes[16]).toBe(bits);
        expect([bytes.readUInt16LE(12), bytes.readUInt16LE(14)]).toEqual([317, 317]);
        expect(bytes.length).toBe(18 + 317 * 317 * bits / 8);
        expect([...bytes.subarray(18, 18 + bits / 8)]).toEqual(bits === 32 ? [0, 0, 0, 0] : [255, 255, 255]);
    }
    expect(bundles).toHaveLength(0);
    await page.locator('[data-tab="svg"].segmented-control-tab').click();
    await expect(page.locator('#export-3mf-btn')).toBeEnabled();
    expect(bundles.length).toBeGreaterThan(0);
    const project = await save(page, '#export-3mf-btn');
    expect(project.name).toMatch(/\.3mf$/);
    const files = unpackZip(project.bytes);
    expect([...files.keys()].filter(name => name.startsWith('3D/Objects/'))).toHaveLength(3);
    const plate = JSON.parse(files.get('Metadata/plate_1.json').toString());
    expect(plate.filament_colors.sort()).toEqual(['#262227', '#CE8725', '#FFF0C2']);
    await openStudioTool(page, 'svg', 'Export');
    await page.locator('#svg-export-footer .export-advanced-group > summary').click();
    const objFiles = unpackZip((await save(page, '#export-obj-btn')).bytes);
    expect(objFiles.size).toBe(2);
    const mesh = [...objFiles].find(([name]) => name.endsWith('.obj'))[1].toString();
    const materialName = mesh.match(/^mtllib (.+)$/m)[1];
    const colors = objFiles.get(materialName).toString();
    expect(mesh).toMatch(/^f /m);
    expect(mesh).toMatch(/^usemtl /m);
    for (const [, material] of mesh.matchAll(/^usemtl (.+)$/gm)) {
        expect(colors).toContain('newmtl ' + material + '\n');
    }
    const layers = unpackZip((await save(page, '#export-layers-btn')).bytes);
    expect(layers.size).toBeGreaterThan(1);
    for (const [filename, data] of layers) {
        expect(filename).toMatch(/\.svg$/);
        expect(data.toString()).toContain('<path');
    }
});

test('Bambu and Logo can preview layers and save valid 3MF files on computers without WebGL', async ({ page }) => {
    await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
            return type.includes('webgl') ? null : getContext.call(this, type, ...args);
        };
    });
    for (const [slug, start, exportBtn] of [
        ['3d-obj', '#try-image', '#export-3mf-btn'],
        ['logo', '#logo-html-render-btn', '#logo-export-3mf-btn']
    ]) {
        await page.goto('/' + slug);
        await page.locator(start).click();
        await expect(page.locator(exportBtn)).toBeEnabled({ timeout: 14000 });
        const preview = page.locator('.model-preview-card:visible');
        await expect(preview.getByText(/Flat view/)).toBeVisible();
        await expect(preview.locator('[data-obj-navigation]')).toBeHidden();
        await expect(preview.locator('.maker-studio-fit')).toBeHidden();
        const colors = await preview.locator('.flat-model-canvas').evaluate(canvas => {
            const { width, height } = canvas;
            const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
            const painted = new Set();
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] === 255) painted.add(pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2]);
            }
            return painted.size;
        });
        expect(colors).toBeGreaterThan(1);
        const files = unpackZip((await save(page, exportBtn)).bytes);
        expect(files.has('Metadata/plate_1.png')).toBe(true);
        const objects = [...files].filter(([name]) => name.startsWith('3D/Objects/'));
        expect(objects.length).toBeGreaterThan(1);
        for (const [, model] of objects) expect(model.toString()).toContain('<triangle ');
    }
});

test('bulk saves the edited dimensions, filename and chosen photo without an extra Apply', async ({ page }) => {
    await page.goto('/bulk');
    await page.locator('#try-image').click();
    await expect(page.locator('#bulk-export-count')).toContainText('2 images');
    const original = await page.locator('#bulk-selected-name').innerText();
    await page.locator('#bulk-next').click();
    await expect(page.locator('#bulk-selected-name')).not.toHaveText(original);
    await page.locator('#bulk-remove').click();
    await expect(page.locator('#bulk-selected-name')).toHaveText(original);
    await page.locator('#bulk-settings > summary').click();
    await page.getByRole('button', { name: 'Fixed size' }).click();
    await expect(page.locator('.bulk-chip-row .active')).toHaveCount(0);
    await page.locator('#bulk-target-width').fill('391');
    await page.locator('#bulk-target-height').fill('240');
    await page.locator('#bulk-fit-mode').selectOption('cover');
    await page.locator('.bulk-options summary').click();
    await page.locator('#bulk-keep-names-toggle').click();
    await page.locator('#bulk-output-name').fill('leaves.2026');
    const { name, bytes } = await save(page, '#bulk-download-btn');
    expect(name).toBe('leaves.2026.zip');
    const files = unpackZip(bytes);
    expect([...files.keys()]).toEqual(['leaves.2026_1.png']);
    expect(pngSize(files.get('leaves.2026_1.png'))).toEqual([391, 240]);
});

test('text survives resizing and clearing the drawing is reversible', async ({ page }) => {
    await page.goto('/annotate');
    await page.locator('#try-image').click();
    await page.locator('[data-annotate-tool="text"]').click();
    await page.locator('#annotate-canvas').click();
    const input = page.locator('#annotate-text-input');
    await input.fill('Milo • 강아지');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(input).toHaveValue('Milo • 강아지');
    await input.press('Enter');
    const picture = await save(page, '#annotate-save-png-btn');
    expect(pngSize(picture.bytes)).toEqual([800, 800]);
    await page.locator('#annotate-clear-btn').click();
    await expect(page.locator('#annotate-clear-btn')).toBeDisabled();
    await page.locator('#annotate-undo-btn').click();
    await expect(page.locator('#annotate-clear-btn')).toBeEnabled();
    expect((await save(page, '#annotate-save-png-btn')).bytes.equals(picture.bytes)).toBe(true);
    await page.locator('#annotate-redo-btn').click();
    expect((await save(page, '#annotate-save-png-btn')).bytes.equals(picture.bytes)).toBe(false);
});

test('combine keeps the actual page selection and filename when moving the save controls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/pdf');
    await page.locator('[data-pdf-task="combine"]').click();
    await page.getByRole('button', { name: 'Try an example' }).click();
    const exportBtn = page.locator('#pdf-merge-btn');
    await expect(exportBtn).toBeEnabled();
    await expect(exportBtn).toBeInViewport({ ratio: 1 });
    await page.locator('#pdf-output-name').fill('class.pdf');
    await page.locator('#pdf-rotate-right-btn').click();
    await page.setViewportSize({ width: 1024, height: 768 });
    const pane = await page.locator('.pdf-choose-main').boundingBox();
    for (const preview of await page.locator('.pdf-thumb').all()) {
        const thumb = await preview.boundingBox();
        expect(thumb.x + thumb.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    }
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByRole('link', { name: 'Go to export settings' }).click();
    await expect(exportBtn).toBeInViewport();
    const { name, bytes } = await save(page, '#pdf-merge-btn');
    expect(name).toBe('class.pdf');
    expect((await PDFDocument.load(bytes)).getPages().map(p => p.getRotation().angle)).toEqual([90, 0]);
});

test('a new logo name locks the old download while leaving and returning to the tool', async ({ page }) => {
    await page.goto('/logo');
    await page.locator('#logo-edit-name').click();
    const text = page.locator('#logo-builder-text');
    await expect(text).toBeFocused();
    await text.fill('BLUE');
    const save = page.locator('#logo-export-3mf-btn');
    await expect(save).toBeEnabled();
    const previous = await page.locator('#logo-svg-preview').getAttribute('src');
    await text.fill('GOLD');
    await expect(save).toBeDisabled();
    await page.locator('.segmented-control-tab[data-tab="raster"]').click();
    await expect(page.locator('#tab-raster')).toBeVisible();
    await page.locator('.segmented-control-tab[data-tab="logo"]').click();
    await expect(save).toBeEnabled();
    await expect(text).toHaveValue('GOLD');
    expect(await page.locator('#logo-svg-preview').getAttribute('src') === previous).toBe(false);
});

test('a narrow phone can crop by shape, adjust by keyboard, cancel or save only the visible crop', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/raster');
    await page.locator('#try-image').click();
    const crop = page.locator('#raster-crop-toggle');
    const saveButton = page.locator('#save-resized-png-btn');
    await crop.click();
    await expect(saveButton).toBeDisabled();
    const wide = page.getByRole('button', { name: '16:9', exact: true });
    await wide.click();
    const top = () => page.locator('#raster-crop-box').evaluate(el => parseFloat(el.style.top));
    const before = await top();
    await wide.press('Shift+ArrowDown');
    expect(await top()).toBeGreaterThan(before);
    await wide.press('Escape');
    await expect(saveButton).toBeEnabled();
    await expect(page.locator('#raster-height')).toHaveValue('800');
    await crop.click();
    await wide.click();
    await page.locator('#raster-rotate-cw').click();
    await expect(page.locator('#raster-crop-readout')).toHaveText('450 × 800');
    await expect(saveButton).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.locator('#raster-crop-apply').click();
    expect(pngSize((await save(page, '#save-resized-png-btn')).bytes)).toEqual([450, 800]);
});

test('replacing a picture protects edits made here and in the other photo tool', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/annotate');
    await page.locator('#try-image').click();
    await page.locator('[data-annotate-tool="text"]').click();
    await page.locator('#annotate-canvas').click();
    const text = page.locator('#annotate-text-input');
    await text.fill('Keep this!');
    await text.press('Enter');
    await page.locator('[data-stage-tools-toggle]').click();
    await page.locator('.stage-header [data-tab="raster"]').click();
    await page.locator('#raster-rotate-cw').click();
    const replacement = {
        name: 'second.svg', mimeType: 'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220"><rect width="360" height="220" fill="navy"/></svg>')
    };
    const choose = () => page.locator('#file-input').setInputFiles(replacement);
    const dialog = page.getByRole('dialog', { name: 'Replace this picture?' });
    await choose();
    await expect(dialog).toContainText('Raster and Annotate');
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.locator('#raster-width')).toHaveValue('800');
    await save(page, '#save-resized-png-btn');
    await choose();
    await expect(dialog).toContainText('in Annotate.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#raster-width')).toHaveValue('800');
    await choose();
    await dialog.getByRole('button', { name: 'Replace picture' }).click();
    await expect(page.locator('#raster-width')).toHaveValue('360');
    await page.locator('#raster-rotate-cw').click();
    await save(page, '#save-resized-png-btn');
    await choose();
    await expect(page.locator('#raster-width')).toHaveValue('360');
    await expect(dialog).toBeHidden();
});

test('a failed or canceled photo link never replaces a work in progress', async ({ page }) => {
    await page.goto('/raster');
    await page.locator('#try-image').click();
    await page.locator('#raster-width').fill('333');
    const url = page.locator('#url-input');
    await page.route('**/not-an-image.png', route => route.fulfill({ status: 404, body: '' }));
    await url.fill('https://example.test/not-an-image.png');
    await url.press('Enter');
    await expect(page.locator('#status-text')).toContainText('Your current image is unchanged');
    const slow = 'https://example.test/slow.png';
    let resume;
    const hold = new Promise(resolve => { resume = resolve; });
    await page.route(slow, async route => {
        await hold;
        await route.abort().catch(() => {});
    });
    try {
        await url.fill(slow);
        await Promise.all([page.waitForRequest(slow), url.press('Enter')]);
        await page.locator('#cancel-image-import').click();
        await expect(page.locator('#status-text')).toHaveText(/Import canceled.*unchanged/);
        await expect(page.locator('#loader-overlay')).toBeHidden();
    } finally {
        resume();
    }
    expect(pngSize((await save(page, '#save-resized-png-btn')).bytes)).toEqual([333, 333]);
});

test('PDF image width is live, stays invalid across formats and saves the exact pixels', async ({ page }) => {
    await page.goto('/pdf');
    await page.locator('[data-pdf-task="pdf-images"]').click();
    await page.getByRole('button', { name: 'Try an example' }).click();
    const width = page.locator('#pdf-image-width-input');
    const exportBtn = page.locator('#pdf-export-images-btn');
    await expect(exportBtn).toBeEnabled();
    await width.fill('9');
    await page.locator('[data-pdf-image-format="jpg"]').click();
    await expect(width).toHaveValue('9');
    await expect(exportBtn).toBeDisabled();
    await expect(page.locator('#pdf-image-export-dims')).toContainText('Enter a whole number');
    await page.locator('[data-pdf-image-format="png"]').click();
    await width.fill('414');
    await expect(page.locator('#pdf-image-export-dims')).toContainText('414 × 279');
    const { bytes } = await save(page, '#pdf-export-images-btn');
    expect(pngSize(firstFile(bytes))).toEqual([414, 279]);
});

test('without native WebP encoding, both drawing and PDF downloads decode as WebP', async ({ page }) => {
    await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.toDataURL;
        HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
            return original.call(this, type === 'image/webp' ? 'image/png' : type, quality);
        };
    });
    async function webpSize(bytes) {
        expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
        expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
        return page.evaluate(async data => {
            const image = new Image();
            image.src = 'data:image/webp;base64,' + data;
            await image.decode();
            return [image.naturalWidth, image.naturalHeight];
        }, bytes.toString('base64'));
    }
    await page.goto('/annotate');
    await page.locator('#try-image').click();
    expect(await webpSize((await save(page, '#annotate-save-webp-btn')).bytes)).toEqual([800, 800]);
    await page.goto('/pdf');
    await page.locator('[data-pdf-task="pdf-images"]').click();
    await page.getByRole('button', { name: 'Try an example' }).click();
    await page.locator('[data-pdf-image-format="webp"]').click();
    await page.locator('#pdf-image-width-input').fill('414');
    const archive = await save(page, '#pdf-export-images-btn');
    expect(await webpSize(firstFile(archive.bytes))).toEqual([414, 279]);
});
