const { test, expect } = require('@playwright/test');

const source = {
    name: 'viewport-proof.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="280" height="180"><rect width="280" height="180" rx="24" fill="#5a282e"/><circle cx="75" cy="90" r="46" fill="#d3a75c"/><path d="M135 104 168 42 236 138Z" fill="#e9dfc7"/></svg>')
};

async function buildPreview(page) {
    await page.goto('/3d-obj');
    await page.locator('#file-input').setInputFiles(source);
    await expect(page.locator('#obj-preview-placeholder')).toBeHidden({ timeout: 40_000 });
    return page.locator('#obj-preview-canvas');
}

test('Bambu canvas permits wheel scrolling unless gestures were explicitly enabled', async ({ page }) => {
    const canvas = await buildPreview(page);
    await canvas.evaluate(node => node.scrollIntoView({ block: 'center' }));
    const { x, y, width, height } = await canvas.boundingBox();
    const viewport = page.viewportSize();
    const pointerInsideCanvas = () => page.mouse.move(x + width / 2, Math.min(y + height / 2, viewport.height - 40));
    await pointerInsideCanvas();
    const scrollBefore = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, 180);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scrollBefore);

    const gestures = page.getByRole('button', { name: '3D gestures' });
    await gestures.click();
    await expect(gestures).toHaveAttribute('aria-pressed', 'true');
    const consumed = async (modifiers = {}) => canvas.evaluate((node, flags) => !node.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 50, ...flags })
    ), modifiers);
    expect(await consumed()).toBe(true);
    expect(await consumed({ ctrlKey: true })).toBe(false);
    expect(await consumed({ metaKey: true })).toBe(false);
    await page.keyboard.press('Escape');
    await expect(gestures).toHaveAttribute('aria-pressed', 'false');
    await expect(gestures).toBeFocused();
    expect(await consumed()).toBe(false);
});

test('Bambu touch and keyboard have camera actions without turning on gestures', async ({ browser }) => {
    const mobile = await browser.newContext({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true });
    try {
        const page = await mobile.newPage();
        const canvas = await buildPreview(page);
        const navigation = page.getByRole('group', { name: '3D camera controls' });
        const rotateGroup = navigation.getByRole('group', { name: 'Rotate', exact: true });
        const rotate = navigation.getByRole('button', { name: 'Rotate right' });
        const zoom = navigation.getByRole('button', { name: 'Zoom in' });
        await expect(navigation).toBeVisible();
        const slots = await rotateGroup.getByRole('button').evaluateAll(nodes =>
            nodes.map(node => Math.round(node.getBoundingClientRect().top)));
        expect(slots).toHaveLength(4);
        expect(new Set(slots).size).toBe(1);
        const check = await page.locator('#svg-preflight-status').boundingBox();
        const download = await page.getByRole('button', {name:'Download AMS-ready 3MF'}).boundingBox();
        const metrics = await page.locator('.folio-print-metrics').boundingBox();
        expect(check.y).toBeLessThan(download.y);
        expect(download.y).toBeLessThan(metrics.y);
        // Capture WebGL after the action without depending on preserved buffers.
        const sampleAction = async (button, input) => {
            const bound = await button.boundingBox();
            expect(bound.width).toBeGreaterThanOrEqual(44);
            expect(bound.height).toBeGreaterThanOrEqual(44);
            const framed = await canvas.screenshot();
            await input();
            expect(await canvas.screenshot()).not.toEqual(framed);
        };
        await sampleAction(rotate, () => rotate.tap());
        await zoom.focus();
        await sampleAction(zoom, () => page.keyboard.press('Enter'));
        const gestures = navigation.getByRole('button', { name: '3D gestures' });
        await expect(gestures).toHaveAttribute('aria-pressed', 'false');
        await expect(canvas).toHaveCSS('touch-action', 'auto');
        await gestures.tap();
        await expect(canvas).toHaveCSS('touch-action', 'none');
        await page.locator('h1').tap();
        await expect(canvas).toHaveCSS('touch-action', 'auto');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
        await mobile.close();
    }
});
