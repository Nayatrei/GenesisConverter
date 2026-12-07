const { test, expect } = require('@playwright/test');

test('root shows the book cover and a single contents list, without a chapter showcase', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Genesis Editor' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Contents', exact: true }).getByRole('link')).toHaveCount(6);
    await expect(page.locator('.codex-cover-mark')).toHaveAttribute('src', await page.locator('.stage-brand-mark').getAttribute('src'));
    await expect.poll(() => page.locator('.codex-cover-art').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator('body')).not.toContainText(/[가-힣]/);
    await expect(page.getByRole('region', { name: 'Tool chapters', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open the book', exact: true })).toHaveCount(0);
    await expect(page.locator('main img[src*="foundry-example"]')).toHaveCount(0);
    await expect(page.getByRole('contentinfo', { name: 'Genesis Frameworks company information' })).toBeVisible();
});

test('the keyboard skip link still takes focus to the tools on Home', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to tools', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/#tools$/);
    await expect(page.getByRole('navigation', { name: 'Contents', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('navigation', { name: 'Contents', exact: true }).getByRole('link', { name: 'Bambu 3D', exact: true })).toBeFocused();
});

test('contents links open their dedicated tool slugs', async ({ page }) => {
    const tools = [
        ['Bambu 3D', '/3d-obj', 'svg'],
        ['Logo to 3D', '/logo', 'logo'],
        ['Raster', '/raster', 'raster'],
        ['Bulk Resize', '/bulk', 'bulk'],
        ['PDF Tools', '/pdf', 'pdf'],
        ['Annotate', '/annotate', 'annotate']
    ];

    for (const [name, route, tab] of tools) {
        await page.goto('/');
        await page.getByRole('navigation', { name: 'Contents', exact: true }).getByRole('link', { name, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${route}$`));
        await expect(page.locator(`.segmented-control-tab[data-tab="${tab}"]`)).toHaveClass(/active/);
    }
});

test('landing layout has no horizontal overflow on phone and desktop', async ({ page }) => {
    for (const viewport of [{ width: 320, height: 720 }, { width: 1440, height: 1000 }]) {
        await page.setViewportSize(viewport);
        await page.goto('/');
        await expect(page.getByRole('navigation', { name: 'Contents', exact: true }).getByRole('link', { name: 'PDF Tools', exact: true })).toBeVisible();

        const dimensions = await page.evaluate(() => ({
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth
        }));
        expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
    }
});

test('recent tool link remembers the last tool opened', async ({ page }) => {
    await page.goto('/bulk');
    await page.goto('/');
    await expect(page.locator('#recent-tool-link')).toHaveAttribute('href', '/bulk');
});
