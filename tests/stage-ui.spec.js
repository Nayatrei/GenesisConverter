const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

const routes = ['/', '/3d-obj', '/logo', '/raster', '/bulk', '/pdf', '/annotate'];

for (const width of [390, 1440]) {
    test(`Stage design is shared by Home and all six tools at ${width}px`, async ({ page }) => {
        for (const route of routes) {
            await page.setViewportSize({ width, height: 1000 });
            await page.goto(route);
            await expect(page.locator('body')).toHaveClass(/immersive-stage/);
            await expect(page.locator('.stage-brand')).toBeVisible();
            await expect(page.locator('h1')).toHaveCount(1);
            if (route !== '/') {
                await expect(page.locator('#loader-overlay')).toBeHidden();
                await expect(page.locator('.segmented-control-tab')).toHaveCount(6);
            }
            const layout = await page.evaluate(() => {
                const sheet = [...document.styleSheets].find(s => s.href?.includes('/stage-theme.css?'));
                const workspace = document.querySelector('.app-workspace');
                return {
                    overflow: document.documentElement.scrollWidth > innerWidth,
                    darkScheme: getComputedStyle(document.documentElement).colorScheme,
                    sheetLoaded: Boolean(sheet?.cssRules.length),
                    noSidebar: !document.querySelector('.app-sidebar, .stage-inspector-rail, #mobile-controls-toggle'),
                    controlsInMain: !workspace || ['sidebar-import-section', 'sidebar-adjust-section', 'sidebar-primary-footer'].every(id => workspace.contains(document.getElementById(id)))
                };
            });
            expect(layout.overflow, route).toBe(false);
            expect(layout.darkScheme, route).toBe('dark');
            expect(layout.sheetLoaded, route).toBe(true);
            expect(layout.noSidebar, route).toBe(true);
            expect(layout.controlsInMain, route).toBe(true);
            if (route === '/bulk') {
                await expect(page.locator('.bulk-format-tab.active')).toHaveCSS('color', 'rgb(89, 30, 37)');
                await expect(page.getByRole('heading', { name: 'Batch output' })).toBeHidden();
                await expect(page.locator('.bulk-format-tab[data-format="jpg"]')).toBeEnabled();
            }
        }
    });
}

test('controls and exports stay in the main workflow without cloning or responsive relocation', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/raster');
    const footer = page.locator('#download-footer');
    await expect(page.locator('#main-content #download-footer')).toHaveCount(1);
    await footer.evaluate(node => node.dataset.qaIdentity = 'same-export-node');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#main-content #download-footer')).toHaveCount(1);
    await expect(footer).toHaveAttribute('data-qa-identity', 'same-export-node');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('#main-content #download-footer')).toHaveCount(1);
    await expect(footer).toHaveAttribute('data-qa-identity', 'same-export-node');
    await expect(page.locator('#save-resized-png-btn')).toHaveCount(1);
    await page.locator('[data-tab="logo"]').click();
    await expect(page.locator('#tab-logo .logo-source-card')).toHaveCount(1);
    await page.locator('.logo-source-card').evaluate(node => node.dataset.qaIdentity = 'same-source-node');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#tab-logo .logo-source-card')).toHaveAttribute('data-qa-identity', 'same-source-node');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('#tab-logo .logo-source-card')).toHaveAttribute('data-qa-identity', 'same-source-node');
    await expect(page.locator('main #import-btn')).toHaveCount(1);
    await expect(page.locator('main #generate-preview-btn')).toHaveCount(1);
    await page.locator('[data-tab="pdf"]').click();
    await expect(page.locator('#tab-pdf #pdf-task-navigation [data-pdf-task]')).toHaveCount(5);
});

test('closing Bambu source does not disable Raster or Annotate intake', async ({ page }) => {
    await page.goto('/3d-obj');
    const menu = page.locator('.stage-header');
    const bambuSource = page.getByRole('button', {name:'Source image',exact:true});
    await bambuSource.click();
    await expect(bambuSource).toHaveAttribute('aria-expanded','false');
    for (const name of ['Raster','Annotate']) {
        await menu.getByRole('link', {name,exact:true}).click();
        const input = page.getByRole('button', {name:'Choose image',exact:true});
        const event = page.waitForEvent('filechooser');
        await input.click();
        await (await event).setFiles([]);
        await expect(input).toBeFocused();
    }
    await menu.getByRole('link', {name:'Bambu 3D',exact:true}).click();
    await expect(bambuSource).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#sidebar-import-content')).toHaveAttribute('inert', '');
});

test('Home is the cover and the top navigation reaches all six folios with history', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.codex-cover-art')).toBeVisible();
    await expect(page.locator('.folio-book')).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Contents', exact: true }).getByRole('link', { name: 'Bambu 3D', exact: true }).click();
    const routes = ['/3d-obj', '/logo', '/raster', '/bulk', '/pdf', '/annotate'];
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    const navTabs = ['Bambu 3D', 'Logo', 'Raster', 'Bulk', 'PDF', 'Annotate'];
    for (const [index, route] of routes.entries()) {
        await expect(page).toHaveURL(url => url.pathname === route);
        await expect(page.locator('.folio-book')).toHaveCSS('background-image', /folio-parchment\.webp/);
        await expect(page.locator('[data-case-chapter]')).toHaveText(`Chapter 0${index + 1}`);
        await expect(page.locator('.codex-cover-art')).toHaveCount(0);
        if (index + 1 === routes.length) break;
        const next = navigation.getByRole('link', { name: navTabs[index + 1], exact: true });
        await expect(next).toHaveAttribute('href', routes[index + 1]);
        await next.click();
        await expect(page.locator('[data-case-title]')).toBeFocused();
    }
    await expect(page.getByRole('navigation', { name: 'Chapter navigation' })).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('[data-case-chapter]')).toHaveText('Chapter 05');
    await expect(navigation.getByRole('link', { name: 'PDF', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('Annotate keeps empty states and tool options hidden, then draws and exports PNG', async ({ page }) => {
    await page.goto('/annotate');
    await expect(page.locator('#annotate-content')).toBeHidden();
    const choose = page.getByRole('button', { name: 'Choose image', exact: true });
    await expect(choose).toHaveCount(1);
    await expect(page.getByRole('textbox', { name: 'Image URL' })).toBeVisible();
    await expect(page.locator('#annotate-download-footer')).toBeHidden();
    const picker = page.waitForEvent('filechooser');
    await choose.click();
    await (await picker).setFiles({
        name: 'stage-qa.svg', mimeType: 'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#637e77"/></svg>')
    });
    await expect(page.locator('#annotate-content')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Replace image', exact: true })).toBeVisible();
    await expect(page.locator('[data-annotate-option="text"]')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('[data-annotate-tool="arrow"]').click();
    await expect(page.getByRole('button', { name: 'Arrow', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const canvas = page.locator('#annotate-canvas');
    await canvas.scrollIntoViewIfNeeded();
    const r = await canvas.boundingBox();
    await page.mouse.move(r.x + r.width * .25, r.y + r.height * .4);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * .7, r.y + r.height * .65, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('#annotate-undo-btn')).toBeEnabled();
    const downloadEvent = page.waitForEvent('download');
    await page.locator('#annotate-save-png-btn').click();
    const download = await downloadEvent;
    const bytes = fs.readFileSync(await download.path());
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(320);
    expect(bytes.readUInt32BE(20)).toBe(200);
    await page.locator('#annotate-undo-btn').click();
    await expect(page.locator('#annotate-undo-btn')).toBeDisabled();
    await expect(page.locator('#annotate-redo-btn')).toBeEnabled();

    // Leaving a tool for another tool's drop must not replace its source or
    // discard its history. In particular, OCR accepts images but owns them.
    const original = await page.locator('#source-image').getAttribute('src');
    await page.locator('.stage-header [data-tab="pdf"]').click();
    await page.locator('[data-pdf-task="ocr"]').click();
    await page.locator('#pdf-ocr-dropzone').evaluate(async (dropzone) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        canvas.getContext('2d').fillRect(0, 0, 8, 8);
        const png = await new Promise(resolve => canvas.toBlob(resolve));
        const transfer = new DataTransfer();
        transfer.items.add(new File([png], 'separate-ocr-source.png', { type: 'image/png' }));
        dropzone.dispatchEvent(new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:transfer}));
    });
    await expect(page.locator('#pdf-ocr-file-name')).toHaveText('separate-ocr-source.png');
    await page.locator('.stage-header [data-tab="annotate"]').click();
    await expect(page.locator('#source-image')).toHaveAttribute('src', original);
    await expect(page.locator('#annotate-redo-btn')).toBeEnabled();
    await page.locator('#annotate-redo-btn').click();
    await expect(page.locator('#annotate-object-count')).toHaveText('1 object');
});

test('3D export actions are readable inside the main workflow', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/3d-obj');
    for (const tab of ['svg', 'logo']) {
        await page.locator(`.segmented-control-tab[data-tab="${tab}"]`).click();
        await page.locator(`#tab-${tab} .maker-studio-rail`).getByRole('button', { name: 'Export', exact: true }).click();
        const layout = await page.locator(`main [data-tab-footer="${tab}"]`).evaluate(footer => {
            const group = footer.querySelector('.export-recommended-group');
            return {
                footerWidth: footer.clientWidth,
                groupWidth: group.clientWidth,
                clippedActions: [...group.querySelectorAll('button')].filter(b => b.scrollWidth > b.clientWidth + 1).length
            };
        });
        expect(layout.groupWidth).toBeGreaterThan(layout.footerWidth * .45);
        expect(layout.clippedActions).toBe(0);
    }
});

test('mobile Annotate scrolls across a tall image until a tool is chosen', async ({ browser }) => {
    const context = await browser.newContext({ viewport:{width:320,height:720}, hasTouch:true, isMobile:true });
    const page = await context.newPage();
    try {
        await page.goto('/annotate');
        await page.locator('#file-input').setInputFiles({
            name:'portrait-proof.svg', mimeType:'image/svg+xml',
            buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="650"><rect width="360" height="650" fill="#f3e3c6"/></svg>'),
        });
        const canvas = page.locator('#annotate-canvas');
        const scrollControl = page.getByRole('button', {name:'Scroll page',exact:true});
        await expect(scrollControl).toHaveAttribute('aria-pressed','true');
        const session = await context.newCDPSession(page);
        async function swipe() {
            await canvas.evaluate(el => el.scrollIntoView({block:'center'}));
            const {x,y,width,height} = await canvas.boundingBox();
            const cy = Math.min(670,Math.max(284,y + height / 2));
            const before = await page.evaluate(() => scrollY);
            const point = dy => ({x:Math.round(x + width / 2), y:Math.round(cy - dy), id:1});
            await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});
            for (let i=1; i<=7; i++) {
                await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i*14)]});
            }
            await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
            return before;
        }
        const initial = await swipe();
        await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(initial);
        await expect(page.locator('#annotate-object-count')).toHaveText('0 objects');
        await page.getByRole('button',{name:'Pen',exact:true}).tap();
        await expect(canvas).toHaveCSS('touch-action','none');
        await swipe();
        await expect(page.locator('#annotate-object-count')).toHaveText('1 object');
        await scrollControl.tap();
        await expect(page.locator('#annotate-undo-btn')).toBeEnabled();
        await expect(canvas).toHaveCSS('touch-action','pan-y pinch-zoom');
    } finally {
        await context.close();
    }
});
