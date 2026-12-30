const { test, expect } = require('@playwright/test');

async function loadRaster(page) {
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto('/raster');
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose image', exact: true })).toHaveCount(1);
    await expect(page.locator('#download-footer')).toBeHidden();
    await page.getByRole('textbox', { name: 'Image URL' }).fill(new URL('/genesis-logo.png', page.url()).href);
    await page.getByRole('textbox', { name: 'Image URL' }).press('Enter');
    await expect(page.locator('#raster-content')).toBeVisible();
    return errors;
}

test('raster edit hub: transforms, crop, adjustments, webp export', async ({ page }) => {
    const errors = await loadRaster(page);

    const dims = page.locator('#original-dims');
    await expect(dims).not.toHaveText('—');
    const before = (await dims.textContent()).trim();
    const [w, h] = before.split('×').map(Number);
    expect(Number.isFinite(w) && Number.isFinite(h)).toBe(true);

    // Rotate 90° CW swaps the reported dimensions.
    await page.locator('#raster-rotate-cw').click();
    await expect(dims).toHaveText(`${h}×${w}`);
    await page.locator('#raster-rotate-ccw').click();
    await expect(dims).toHaveText(`${w}×${h}`);

    // Flips leave the dimensions alone but must not throw.
    await page.locator('#raster-flip-h').click();
    await page.locator('#raster-flip-v').click();
    await expect(dims).toHaveText(`${w}×${h}`);

    // Crop mode shows the overlay; applying it shrinks the working image.
    await page.locator('#raster-crop-toggle').click();
    await expect(page.locator('#raster-crop-overlay')).toBeVisible();
    await expect(page.locator('#raster-crop-actions')).toBeVisible();

    await expect(page.locator('#raster-crop-readout')).toHaveText(`${w} × ${h}`);

    const seHandle = page.locator('[data-handle="se"]');
    await seHandle.scrollIntoViewIfNeeded();
    await seHandle.hover();
    await page.mouse.down();
    const cropBox = await page.locator('#raster-crop-box').boundingBox();
    await page.mouse.move(cropBox.x + cropBox.width / 2, cropBox.y + cropBox.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(page.locator('#raster-crop-readout')).not.toHaveText(`${w} × ${h}`);
    await page.locator('#raster-crop-apply').click();
    await expect(page.locator('#raster-crop-overlay')).toBeHidden();
    const cropped = (await dims.textContent()).trim();
    expect(cropped).not.toBe(before);

    // Preset chip drives the sliders.
    await page.locator('[data-preset="mono"]').click();
    await expect(page.locator('[data-preset="mono"]')).toHaveClass(/active/);
    await expect(page.locator('#raster-adjust-saturation')).toHaveValue('-100');

    // Reset returns every slider to neutral.
    await page.locator('#raster-adjust-reset').click();
    await expect(page.locator('#raster-adjust-saturation')).toHaveValue('0');
    await expect(page.locator('[data-preset="original"]')).toHaveClass(/active/);

    // A manual slider move clears the preset match.
    await page.locator('#raster-content').getByText('Light and color', { exact: true }).click();
    await page.locator('#raster-adjust-contrast').fill('40');
    await page.locator('#raster-adjust-contrast').dispatchEvent('input');
    await expect(page.locator('[data-preset="original"]')).not.toHaveClass(/active/);

    // Estimates settle to a real byte figure for all four formats.
    for (const id of ['#size-est-jpg', '#size-est-png', '#size-est-webp', '#size-est-tga']) {
        await expect(page.locator(id)).toHaveText(/\d/, { timeout: 20000 });
        await expect(page.locator(id)).not.toHaveText('Estimating...');
    }

    // WEBP download works.
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('#save-resized-webp-btn').click()
    ]);
    expect(download.suggestedFilename()).toMatch(/\.webp$/);
    const webp = await require('node:fs/promises').readFile(await download.path());
    expect(webp.toString('ascii', 0, 4)).toBe('RIFF');
    expect(webp.toString('ascii', 8, 12)).toBe('WEBP');

    // Revert clears crop and transforms.
    await page.locator('#raster-edit-reset').click();
    await expect(dims).toHaveText(before);

    expect(errors, errors.join('\n')).toEqual([]);
});

test('mobile Raster keeps replacement local and exposes a keyboard path from edit to export', async ({ page, browserName }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await loadRaster(page);
    const replace = page.getByRole('button', { name: 'Replace image', exact: true });
    await replace.focus();
    const initialScroll = await page.evaluate(() => scrollY);
    await page.locator('#file-input').dispatchEvent('cancel', { bubbles: true });
    await expect(replace).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(initialScroll);
    const jump = page.getByRole('link', { name: 'Go to export' });
    await jump.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#download-footer')).toBeFocused();
    await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    await expect(page.locator('#save-resized-jpg-btn')).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('a failed Raster replacement leaves the original pixels and file details intact', async ({ page }) => {
    await loadRaster(page);
    const source = page.locator('#source-image');
    const originalSrc = await source.getAttribute('src');
    const originalSize = await page.locator('#original-file-size').textContent();
    await page.locator('#file-input').setInputFiles({
        name: 'damaged.png', mimeType: 'image/png', buffer: Buffer.from('not-image'),
    });
    await expect(page.locator('#status-text')).toContainText('Your current image is unchanged');
    await expect(source).toHaveAttribute('src', originalSrc);
    await page.locator('#raster-rotate-cw').click();
    await expect(page.locator('#original-file-size')).toHaveText(originalSize);
    await expect(page.locator('#original-format')).toHaveText('PNG');
    const url = page.getByRole('textbox',{name:'Image URL'});
    await url.fill('data:image/png;base64,bm90LWltYWdl');
    await url.press('Enter');
    await expect(page.locator('#status-text')).toContainText('Your current image is unchanged');
    await expect(source).toHaveAttribute('src', originalSrc);
    await page.locator('#raster-rotate-ccw').click();
    await expect(page.locator('#original-file-size')).toHaveText(originalSize);
});
