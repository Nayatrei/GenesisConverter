const path = require('node:path');
const { test, expect } = require('@playwright/test');

const MOBILE_SIZES = [
    { width: 320, height: 720 },
    { width: 390, height: 844 },
    { width: 768, height: 900 }
];

async function readLayout(page, footerSelector) {
    return page.evaluate((selector) => {
        const rect = (target) => {
            const element = document.querySelector(target);
            if (!element) return null;
            const bounds = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
                bottom: bounds.bottom,
                height: bounds.height,
                left: bounds.left,
                position: style.position,
                right: bounds.right,
                top: bounds.top,
                width: bounds.width
            };
        };

        const toggle = document.querySelector('#mobile-controls-toggle');
        const toggleBounds = toggle?.getBoundingClientRect();
        const toggleHit = toggleBounds
            ? document.elementFromPoint(
                toggleBounds.left + toggleBounds.width / 2,
                toggleBounds.top + toggleBounds.height / 2
            )?.closest('button')?.id
            : null;

        return {
            brand: rect('.brand-footer'),
            clientWidth: document.documentElement.clientWidth,
            documentWidth: document.documentElement.scrollWidth,
            footer: rect(selector),
            main: rect('#main-content'),
            output: rect('#output-section'),
            rasterPreview: rect('#tab-raster .raster-preview-block'),
            shell: rect('.app-shell'),
            tabs: rect('.segmented-control'),
            toggle: rect('#mobile-controls-toggle'),
            toggleHit,
            topbar: rect('.workspace-topbar')
        };
    }, footerSelector);
}

async function waitForShell(page) {
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page.locator('#output-section')).toBeVisible();
    await expect(page.locator('.brand-footer')).toBeVisible();
}

for (const viewport of MOBILE_SIZES) {
    test(`mobile shell stays in flow at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto('/3d-obj');
        await waitForShell(page);

        const layout = await readLayout(page, '#svg-export-footer');
        expect(layout.documentWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
        expect(layout.toggle).toBeNull();
        expect(layout.tabs.right).toBeLessThanOrEqual(viewport.width);
        expect(layout.topbar.bottom).toBeLessThanOrEqual(layout.main.top + 1);
        expect(layout.footer.height).toBe(0);
        expect(layout.shell.bottom).toBeLessThanOrEqual(layout.brand.top + 1);
    });
}

test('every workflow finishes before the brand footer on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 330, height: 720 });
    await page.goto('/3d-obj');
    await waitForShell(page);

    const workflows = [
        { tab: 'svg', footer: '#svg-export-footer' },
        { tab: 'logo', footer: '#logo-export-footer' },
        { tab: 'raster', footer: '#download-footer' },
        { tab: 'bulk', footer: '#bulk-download-footer' },
        { tab: 'pdf', footer: '#pdf-merge-footer' }
    ];

    for (const workflow of workflows) {
        await page.locator('[data-stage-tools-toggle]').click();
        await page.locator(`.segmented-control-tab[data-tab="${workflow.tab}"]`).click();
        await expect(page.locator(`.segmented-control-tab[data-tab="${workflow.tab}"]`)).toHaveClass(/active/);
        if (workflow.tab === 'raster') {
            await page.locator('#file-input').setInputFiles(path.resolve(__dirname, '..', 'genesis-logo.png'));
            await expect(page.locator(workflow.footer)).toBeVisible();
        }

        const layout = await readLayout(page, workflow.footer);
        expect(layout.documentWidth, `${workflow.tab} horizontal overflow`).toBeLessThanOrEqual(layout.clientWidth + 1);
        if (['svg', 'logo'].includes(workflow.tab)) {
            expect(layout.footer.height).toBe(0);
        } else {
            const preceding = workflow.tab === 'raster' ? layout.rasterPreview : layout.output;
            expect(preceding.bottom, `${workflow.tab} preview before save`).toBeLessThanOrEqual(layout.footer.top + 1);
            expect(layout.footer.position, `${workflow.tab} footer positioning`).not.toBe('fixed');
            expect(layout.footer.bottom, `${workflow.tab} footer/brand order`).toBeLessThanOrEqual(layout.brand.top + 1);
        }
        expect(layout.shell.bottom, `${workflow.tab} shell/brand order`).toBeLessThanOrEqual(layout.brand.top + 1);
    }
});

test('mobile source and conversion settings are directly reachable without a sheet', async ({ page, browserName }) => {
    const nextControl = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    await page.setViewportSize({ width: 330, height: 720 });
    await page.goto('/3d-obj');
    await waitForShell(page);

    await expect(page.locator('#mobile-controls-toggle, #app-sidebar, #mobile-sidebar-backdrop')).toHaveCount(0);
    await expect(page.locator('main #import-btn')).toBeVisible();
    await expect(page.locator('main #generate-preview-btn')).toBeHidden();
    await page.locator('#tab-svg .maker-studio-rail').getByRole('button', {name:'Print', exact:true}).click();
    await expect(page.locator('main #sidebar-adjust-section')).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Conversion & print settings' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#tab-svg .maker-studio-rail').getByRole('button', {name:'Colors', exact:true}).click();
    const colors = page.getByRole('button', { name: /^AMS Colors$/i });
    await colors.focus();
    await page.keyboard.press(nextControl);
    expect(await page.locator('#color-controls-body').evaluate(el => el.contains(document.activeElement))).toBe(false);
    await colors.focus();
    await page.keyboard.press('Space');
    await expect(colors).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press(nextControl);
    await expect(page.locator('#trace-preset-btn')).toBeFocused();
    await expect(page.locator('main #output-colors')).toBeVisible();
    expect(await page.locator('body').evaluate(node => getComputedStyle(node).overflowY)).not.toBe('hidden');
});
