const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

const sign = {
    name: 'studio-proof.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="500"><rect x="20" y="20" width="600" height="460" rx="24" fill="#66282f"/><circle cx="320" cy="250" r="118" fill="#ddbd84"/></svg>')
};

const studio = (page, key) => page.locator(`#tab-${key} .maker-studio`);
const tool = (root, name) => root.getByRole('group', { name: /tools$/ }).getByRole('button', { name, exact: true });

async function makeModel(page, key) {
    await page.goto(key === 'svg' ? '/3d-obj' : '/logo');
    await expect(studio(page, key).locator('.maker-studio-rail')).toBeVisible();
    if (key === 'svg') await page.locator('#file-input').setInputFiles(sign);
    else await page.getByRole('button', { name: 'Update 3D', exact: true }).click();
    await expect(studio(page, key).getByRole('button', { name: 'Download AMS-ready 3MF' })).toBeEnabled();
}

for (const key of ['svg', 'logo']) {
    test(`${key} keeps the desktop rail fixed and its 3MF action above the fold`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 650 });
        await makeModel(page, key);
        const root = studio(page, key);
        const rail = root.locator('.maker-studio-rail');
        const position = await rail.boundingBox();
        const canvas = root.locator('canvas.obj-preview-canvas');
        const print = tool(root, 'Print');
        const colors = tool(root, 'Colors');
        await print.click();
        await expect(root.getByRole('heading', { name: 'Print settings', exact: true })).toBeFocused();
        const originalScale = await page.locator('#obj-scale').inputValue();
        await colors.click();
        await expect(root.getByRole('heading', { name: 'Colors and layers' })).toBeFocused();
        expect(await rail.boundingBox()).toEqual(position);
        await page.keyboard.press('Escape');
        await expect(colors).toBeFocused();
        await expect(colors).toHaveAttribute('aria-expanded', 'false');
        expect(await rail.boundingBox()).toEqual(position);
        await print.click();
        await expect(page.locator('#obj-scale')).toHaveValue(originalScale);
        const modelRect = await canvas.boundingBox();
        const export3mf = root.getByRole('button', { name: 'Download AMS-ready 3MF' });
        await expect(export3mf).toBeInViewport({ratio:1});
        expect(modelRect.height).toBeGreaterThanOrEqual(200);
        expect(await root.evaluate(el => el.getBoundingClientRect().bottom + scrollY)).toBeLessThan(1300);
        expect(await page.evaluate(() => scrollY)).toBe(0);
        const compare = root.getByRole('button', { name: 'View original' });
        await compare.click();
        await expect(root.getByRole('img', { name: /Original source image|Current source logo/ })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(compare).toHaveAttribute('aria-pressed', 'false');
        await tool(root, 'Export').click();
        await expect(root.getByRole('button', { name: 'Prepare Bambu transfer' })).toBeVisible();
        await expect(export3mf).toBeInViewport({ratio:1});
        const [download] = await Promise.all([page.waitForEvent('download'), export3mf.click()]);
        expect((await readFile(await download.path())).subarray(0, 4).toString('hex')).toBe('504b0304');
    });

    test(`${key} fits its primary action into a compact 1024px window`, async ({ page }) => {
        await page.setViewportSize({ width: 1024, height: 650 });
        await makeModel(page, key);
        const root = studio(page, key);
        await tool(root, 'Print').click();
        await expect(root.getByRole('button', { name: 'Download AMS-ready 3MF' })).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => scrollY)).toBe(0);
    });
}

test('mobile tools disclose controls without overlaying the model', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await makeModel(page, 'svg');
    const root = studio(page, 'svg');
    const print = tool(root, 'Print');
    await expect(print).toHaveAttribute('aria-expanded', 'false');
    await print.click();
    const viewer = await root.locator('.maker-studio-view').boundingBox();
    const panel = await root.getByRole('region', { name: 'Print settings', exact: true }).boundingBox();
    expect(panel.y).toBeGreaterThanOrEqual(viewer.y + viewer.height);
    await expect(root.getByRole('heading', { name: 'Print settings', exact: true })).toBeFocused();
    const rail = root.locator('.maker-studio-rail');
    await expect(rail).toBeInViewport({ratio:1});
    const railAtPanel = await rail.boundingBox();
    const header = await page.locator('.stage-header').boundingBox();
    expect(railAtPanel.y).toBeGreaterThanOrEqual(header.y + header.height);
    const firstControl = await page.locator('#obj-scale').boundingBox();
    expect(firstControl.y).toBeGreaterThanOrEqual(railAtPanel.y + railAtPanel.height);
    expect(firstControl.y + firstControl.height).toBeLessThan(844);
    await page.locator('#obj-thickness').press('ArrowRight');
    await expect(page.locator('#obj-thickness')).toHaveValue('0.8');
    await root.getByRole('button', { name: 'Close print settings' }).click();
    await expect(print).toBeFocused();
    await expect(print).toHaveAttribute('aria-expanded','false');
    await print.click();
    await expect(page.locator('#obj-thickness')).toHaveValue('0.8');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
