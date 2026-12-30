const { test, expect } = require('@playwright/test');

const pages = ['/', '/3d-obj', '/logo', '/raster', '/bulk', '/pdf', '/annotate',
    '/guides/', '/guides/image-to-stl.html', '/guides/logo-to-3mf.html'];
const expectedNav = [
    ['Home', '/'], ['Bambu 3D', '/3d-obj'], ['Logo', '/logo'], ['Raster', '/raster'],
    ['Bulk', '/bulk'], ['PDF', '/pdf'], ['Annotate', '/annotate'], ['Guides', '/guides/']
];

test('Home, tools and guides share static navigation and company details without JS', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    try {
        for (const route of pages) {
            await page.goto(route);
            const nav = await page.locator('.stage-header nav a').evaluateAll(nodes =>
                nodes.map(node => [node.textContent.trim(), node.getAttribute('href')]));
            expect(nav, route).toEqual(expectedNav);
            await expect(page.locator('.brand-footer')).toHaveCount(1);
            await expect(page.locator('.brand-footer')).toContainText('Genesis Frameworks');
            await expect(page.locator('.brand-footer')).toContainText('All rights reserved.');
            await expect(page.locator('.brand-footer a[href="mailto:jong@genesisframeworks.com"]')).toHaveCount(1);
            await expect(page.locator('.brand-footer a[href="https://www.linkedin.com/in/jonglee77/"]')).toHaveCount(1);
            for (const link of await page.locator('.brand-footer a[href^="https:"]').all()) {
                await expect(link).toHaveAttribute('target', '_blank');
                await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
            }
        }
    } finally {
        await context.close();
    }
});

test('real navigation links preserve in-app tool state and browser history', async ({ page }) => {
    await page.goto('/');
    await page.locator('.stage-header [data-tab="raster"]').click();
    await expect(page).toHaveURL(/\/raster$/);
    await expect(page.locator('.stage-header [aria-current="page"]')).toHaveText('Raster');
    await page.locator('.app-shell').evaluate(node => node.dataset.qaNavigation = 'preserved');
    await page.locator('.stage-header [data-tab="pdf"]').click();
    await expect(page).toHaveURL(/\/pdf$/);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-qa-navigation', 'preserved');
    await expect(page.locator('.stage-header [aria-current="page"]')).toHaveText('PDF');
    await page.goBack();
    await expect(page.locator('.stage-header [aria-current="page"]')).toHaveText('Raster');
    await page.locator('.stage-header [data-nav-id="home"]').click();
    await expect(page.locator('#hero-title')).toBeVisible();
    await expect(page.locator('.stage-header [aria-current="page"]')).toHaveText('Home');
    await expect(page.locator('[data-footer-year]')).toHaveText(String(new Date().getFullYear()));
});

test('shared header fits desktop and exposes every mobile navigation link without page overflow', async ({ page }) => {
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const route of ['/', '/pdf', '/guides/']) {
            await page.goto(route);
            await expect(page.locator('.stage-header')).toBeVisible();
            await expect(page.locator('.genesis-id-connect')).toBeVisible();
            const compact = width <= 1023;
            const toggle = page.locator('[data-stage-tools-toggle]');
            if (compact) {
                await expect(toggle).toBeVisible();
                await expect(toggle).toHaveAttribute('aria-expanded', 'false');
                await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
                await toggle.click();
                await expect(toggle).toHaveAttribute('aria-expanded', 'true');
                await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link')).toHaveCount(8);
            } else {
                await expect(toggle).toBeHidden();
            }
            const layout = await page.locator('.stage-header').evaluate(header => ({
                overflow: document.documentElement.scrollWidth > innerWidth,
                headerWidth: header.getBoundingClientRect().width,
                navWidth: header.querySelector('nav').getBoundingClientRect().width,
                actionRight: header.querySelector('.stage-header-actions').getBoundingClientRect().right,
                links: [...header.querySelectorAll('nav a')].map(link => ({
                    height: link.getBoundingClientRect().height,
                    flexBasis: getComputedStyle(link).flexBasis,
                    radius: getComputedStyle(link).borderRadius
                }))
            }));
            expect(layout.overflow, `${route} at ${width}`).toBe(false);
            expect(layout.navWidth, `${route} at ${width}`).toBeGreaterThan(100);
            expect(layout.actionRight, `${route} at ${width}`).toBeLessThanOrEqual(width);
            for (const link of layout.links) {
                if (compact) expect(link.height, `${route} at ${width}`).toBeGreaterThanOrEqual(44);
                else expect(link.height, `${route} at ${width}`).toBeLessThanOrEqual(42);
                expect(link.radius).toBe('8px');
            }
        }
    }
});

test('compact Tools disclosure supports keyboard dismiss, in-place navigation and history', async ({ page, browserName }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/pdf');
    const toggle = page.getByRole('button', { name: /Tools.*PDF/ });
    await expect(toggle).toBeVisible();
    await toggle.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    await expect(page.locator('#stage-tools-navigation [data-nav-id="home"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Changing tools from far down the old page should not hide the new
    // heading underneath the sticky header.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(80);
    await toggle.click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Annotate' }).click();
    await expect(page).toHaveURL(/\/annotate$/);
    await expect(page.locator('[data-stage-tools-toggle]')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: /Tools.*Annotate/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Annotate', exact: true })).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await page.goBack();
    await expect(page.getByRole('button', { name: /Tools.*PDF/ })).toBeVisible();
});

test('the compact touch menu does not give an inactive tool a selected surface', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
        const page = await context.newPage();
        await page.goto('/annotate');
        await page.locator('[data-stage-tools-toggle]').tap();
        const nav = page.getByRole('navigation', { name: 'Main navigation' });
        const bulk = nav.getByRole('link', { name: 'Bulk', exact: true });
        // Touch browsers can retain :hover after a tap; force that state so
        // it cannot be mistaken for aria-current in the mobile palette.
        await bulk.hover();
        await expect(bulk).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(nav.locator('[aria-current="page"]')).toHaveText('Annotate');
    } finally {
        await context.close();
    }
});

test('forced colors preserves independent current tool and keyboard focus cues', async ({ page, browserName }) => {
    await page.emulateMedia({forcedColors:'active'});
    await page.setViewportSize({width:390,height:844});
    await page.goto('/pdf');
    const toggle = page.locator('[data-stage-tools-toggle]');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    const current = page.locator('#stage-tools-navigation [aria-current="page"]');
    await expect(current).toHaveCSS('border-inline-start-width','4px');
    await expect(page.locator(':focus-visible')).toHaveText('Home');
    await expect(page.locator(':focus-visible')).toHaveCSS('outline-style','solid');
    const icon = page.locator('.brand-footer-icon');
    await expect(icon).toBeVisible();
    // WebKit can emulate the media query without implementing this CSS property.
    if (await page.evaluate(() => CSS.supports('forced-color-adjust', 'none'))) {
        await expect(icon).toHaveCSS('forced-color-adjust', 'none');
    } else {
        await expect.poll(() => icon.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    }
});

test('footer follows the company manual: 64px logo, 3 columns, mobile stacking', async ({ page }) => {
    for (const width of [320, 767, 768, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto('/');
        const layout = await page.locator('.brand-footer').evaluate(footer => ({
            columns: getComputedStyle(footer.querySelector('.brand-footer-grid')).gridTemplateColumns.split(' ').length,
            logoWidth: footer.querySelector('img').getBoundingClientRect().width,
            logoHeight: footer.querySelector('img').getBoundingClientRect().height,
            imageLoaded: footer.querySelector('img').naturalWidth > 0,
            overflow: document.documentElement.scrollWidth > innerWidth
        }));
        expect(layout.columns).toBe(width < 768 ? 1 : 3);
        expect(layout.logoWidth).toBe(64);
        expect(layout.logoHeight).toBe(64);
        expect(layout.imageLoaded).toBe(true);
        expect(layout.overflow).toBe(false);
    }
});
