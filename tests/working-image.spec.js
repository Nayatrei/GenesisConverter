const path = require('path');
const { test, expect } = require('@playwright/test');
const { openStudioTool } = require('./helpers/maker-studio');

function setRangeValue(locator, value) {
    return locator.evaluate((input, nextValue) => {
        input.value = String(nextValue);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
}

function buildOversizedRectSvg() {
    return `
<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="900" viewBox="0 0 1100 900">
  <rect x="0" y="0" width="1100" height="900" fill="#111827"/>
</svg>`.trim();
}

function parseFootprint(text) {
    const match = /Footprint:\s*([0-9.]+)\s*×\s*([0-9.]+)\s*mm/.exec(text || '');
    if (!match) return null;
    return {
        width: Number.parseFloat(match[1]),
        depth: Number.parseFloat(match[2])
    };
}

test('auto working image helper chooses expected dimensions', async ({ page }) => {
    await page.goto('/3d-obj');

    const result = await page.evaluate(async () => {
        const mod = await import('/modules/raster-utils.js');
        return {
            small: mod.getAutoWorkingImageSpec({ width: 500, height: 400 }),
            longEdge: mod.getAutoWorkingImageSpec({ width: 1600, height: 400, maxPixels: 5_000_000 }),
            pixelBudget: mod.getAutoWorkingImageSpec({ width: 1000, height: 1000, maxEdge: 5_000, maxPixels: 640_000 }),
            both: mod.getAutoWorkingImageSpec({ width: 1600, height: 900, maxEdge: 1400, maxPixels: 810_000 })
        };
    });

    expect(result.small).toMatchObject({
        workingWidth: 500,
        workingHeight: 400,
        workingScale: 1,
        wasReduced: false
    });
    expect(result.longEdge).toMatchObject({
        workingWidth: 1024,
        workingHeight: 256,
        workingScale: 0.64,
        wasReduced: true
    });
    expect(result.pixelBudget).toMatchObject({
        workingWidth: 800,
        workingHeight: 800,
        workingScale: 0.8,
        wasReduced: true
    });
    expect(result.both).toMatchObject({
        workingWidth: 1200,
        workingHeight: 675,
        workingScale: 0.75,
        wasReduced: true
    });
});

test('color and path settings start collapsed in svg and logo sidebars', async ({ page }) => {
    await page.goto('/3d-obj');

    const accordionState = await page.evaluate(() => {
        const readState = (bodyId) => {
            const button = document.querySelector(`[onclick*="${bodyId}"]`);
            const body = document.getElementById(bodyId);
            return {
                expanded: button?.classList.contains('expanded') || false,
                ariaExpanded: button?.getAttribute('aria-expanded'),
                maxHeight: body ? getComputedStyle(body).maxHeight : null
            };
        };

        return {
            svgColor: readState('color-controls-body'),
            svgPath: readState('path-controls-body'),
            logoColor: readState('logo-color-controls-body'),
            logoPath: readState('logo-path-controls-body')
        };
    });

    expect(accordionState.svgColor).toMatchObject({
        expanded: false,
        ariaExpanded: 'false',
        maxHeight: '0px'
    });
    expect(accordionState.svgPath).toMatchObject({
        expanded: false,
        ariaExpanded: 'false',
        maxHeight: '0px'
    });
    expect(accordionState.logoColor).toMatchObject({
        expanded: false,
        ariaExpanded: 'false',
        maxHeight: '0px'
    });
    expect(accordionState.logoPath).toMatchObject({
        expanded: false,
        ariaExpanded: 'false',
        maxHeight: '0px'
    });
});

test('small source keeps full size and avoids oversized notice', async ({ page }) => {
    await page.goto('/3d-obj');
    await page.locator('#file-input').setInputFiles(path.join(process.cwd(), 'genesis-logo.png'));

    await expect(page.locator('#status-text')).toHaveText('Preview generated!', { timeout: 30_000 });
    await expect(page.locator('#original-resolution')).toHaveText('500×500 px');
    await expect(page.locator('#resolution-notice')).not.toContainText('Large source detected.');
    await expect(page.locator('#obj-preview-canvas')).toHaveAttribute('data-full-render-count', '1');
    await expect(page.locator('#loader-overlay')).toBeHidden();
});

test('oversized source uses reduced working image while preserving 3D footprint scale', async ({ page }) => {
    await page.goto('/3d-obj');
    await page.locator('#file-input').setInputFiles({
        name: 'oversized-rect.svg',
        mimeType: 'image/svg+xml',
        buffer: Buffer.from(buildOversizedRectSvg())
    });

    await expect(page.locator('#status-text')).toHaveText('Preview generated!', { timeout: 60_000 });
    await expect(page.locator('#original-resolution')).toHaveText('1100×900 px');
    await expect(page.locator('#resolution-notice')).toContainText('Using 1024×838 internally');
    await expect(page.locator('#obj-preview-placeholder')).toBeHidden({ timeout: 30_000 });

    await setRangeValue(page.locator('#obj-scale'), 50);
    await expect(page.locator('#obj-size-readout')).toContainText('Footprint: 137.5 × 112.5 mm', { timeout: 30_000 });

    const footprint = parseFootprint(await page.locator('#obj-size-readout').textContent());
    expect(footprint.width).toBeCloseTo(137.5, 0);
    expect(footprint.depth).toBeCloseTo(112.5, 0);
});

test('test image completes raised generation and reaches the Bambu handoff', async ({ page, request }) => {
    test.setTimeout(300_000);
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', {
            configurable: true,
            get: () => 'MacIntel'
        });
        window.__GENESIS_BAMBU_PROTOCOL_CALLS__ = [];
        window.__GENESIS_BAMBU_PROTOCOL_HOOK__ = async (url) => {
            window.__GENESIS_BAMBU_PROTOCOL_CALLS__.push(url);
            return true;
        };
    });

    await page.goto('/3d-obj');
    await page.locator('#file-input').setInputFiles(path.join(process.cwd(), 'testImage.png'));

    await expect(page.locator('#status-text')).toHaveText('Preview generated!', { timeout: 60_000 });
    await expect(page.locator('#obj-preview-placeholder')).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('#obj-ams-print-style')).toHaveValue('raised-efficient');
    await expect(page.locator('#obj-face-down-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#obj-preview-canvas')).toHaveAttribute(
        'data-ams-print-style',
        'raised-efficient'
    );
    await expect(page.locator('#svg-model-size-readout')).toHaveAttribute('data-bed-fit', 'fits');
    const printWidth = Number.parseFloat(
        await page.locator('#svg-model-size-readout').getAttribute('data-print-width')
    );
    expect(printWidth).toBeLessThanOrEqual(246);

    await openStudioTool(page, 'svg', 'Export');
    await page.locator('#svg-bambu-open-btn').click();
    await expect(page.locator('#svg-bambu-progress')).toBeVisible();
    await expect(page.locator('#svg-bambu-open-btn')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#svg-bambu-progress')).toHaveAttribute('data-state', 'ready', {
        timeout: 180_000
    });
    expect(await page.evaluate(() => window.__GENESIS_BAMBU_PROTOCOL_CALLS__)).toEqual([]);
    await page.locator('#svg-bambu-open-btn').click();
    await expect(page.locator('#svg-bambu-progress [data-bambu-progress-stage]')).toHaveText(
        'Finish in Bambu Studio'
    );
    await expect(page.locator('#status-text')).toContainText('Bambu Studio launch requested for testImage_');

    const protocolCalls = await page.evaluate(() => window.__GENESIS_BAMBU_PROTOCOL_CALLS__);
    expect(protocolCalls).toHaveLength(1);
    expect(protocolCalls[0]).toMatch(/^bambustudioopen:\/\/https?:\/\//);

    const transferUrl = protocolCalls[0].slice('bambustudioopen://'.length);
    const transferResponse = await request.get(transferUrl);
    expect(transferResponse.ok()).toBe(true);
    expect(transferResponse.headers()['content-type']).toBe('model/3mf');
    const transferBody = await transferResponse.body();
    expect(transferBody.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
});

test('test image completes face-down generation and reaches the Bambu handoff', async ({ page, request }) => {
    test.setTimeout(300_000);
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', {
            configurable: true,
            get: () => 'MacIntel'
        });
        window.__GENESIS_BAMBU_PROTOCOL_CALLS__ = [];
        window.__GENESIS_BAMBU_PROTOCOL_HOOK__ = async (url) => {
            window.__GENESIS_BAMBU_PROTOCOL_CALLS__.push(url);
            return true;
        };
    });

    await page.goto('/3d-obj');
    await page.locator('#file-input').setInputFiles(path.join(process.cwd(), 'testImage.png'));

    await expect(page.locator('#status-text')).toHaveText('Preview generated!', { timeout: 60_000 });
    await expect(page.locator('#original-resolution')).toHaveText('1536×1024 px');
    await expect(page.locator('#resolution-notice')).toContainText('Using 1024×683 internally');
    await expect(page.locator('#obj-preview-placeholder')).toBeHidden({ timeout: 60_000 });

    await page.locator('#obj-face-down-toggle').click();
    await expect(page.locator('#obj-preview-canvas')).toHaveAttribute(
        'data-ams-print-style',
        'face-down',
        { timeout: 60_000 }
    );
    const printWidth = Number.parseFloat(
        await page.locator('#svg-model-size-readout').getAttribute('data-print-width')
    );
    expect(printWidth).toBeLessThanOrEqual(246);

    await page.evaluate(() => {
        window.__BAMBU_HEARTBEAT__ = { last: performance.now(), maxGap: 0 };
        window.__BAMBU_FIRST_FEEDBACK__ = null;
        window.__BAMBU_HEARTBEAT_TIMER__ = setInterval(() => {
            const now = performance.now();
            window.__BAMBU_HEARTBEAT__.maxGap = Math.max(
                window.__BAMBU_HEARTBEAT__.maxGap,
                now - window.__BAMBU_HEARTBEAT__.last
            );
            window.__BAMBU_HEARTBEAT__.last = now;
        }, 50);
        const button = document.querySelector('#svg-bambu-open-btn');
        button?.addEventListener('click', () => {
            const clickAt = performance.now();
            requestAnimationFrame(() => {
                const progress = document.querySelector('#svg-bambu-progress');
                window.__BAMBU_FIRST_FEEDBACK__ = {
                    delay: performance.now() - clickAt,
                    progressVisible: progress ? !progress.hidden : false,
                    busy: button.getAttribute('aria-busy') === 'true'
                };
            });
        }, { capture: true, once: true });
    });
    await openStudioTool(page, 'svg', 'Export');
    await page.locator('#svg-bambu-open-btn').click();
    await expect(page.locator('#svg-bambu-progress')).toBeVisible();
    await expect(page.locator('#svg-bambu-open-btn')).toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => page.evaluate(() => window.__BAMBU_FIRST_FEEDBACK__)).not.toBeNull();
    const firstFeedback = await page.evaluate(() => window.__BAMBU_FIRST_FEEDBACK__);
    expect(firstFeedback.progressVisible).toBe(true);
    expect(firstFeedback.busy).toBe(true);
    expect(firstFeedback.delay).toBeLessThan(1_000);
    await expect(page.locator('#svg-bambu-progress')).toHaveAttribute('data-state', 'ready', {
        timeout: 180_000
    });
    expect(await page.evaluate(() => window.__GENESIS_BAMBU_PROTOCOL_CALLS__)).toEqual([]);
    await page.locator('#svg-bambu-open-btn').click();
    await expect(page.locator('#svg-bambu-progress [data-bambu-progress-stage]')).toHaveText(
        'Finish in Bambu Studio'
    );
    await expect(page.locator('#status-text')).toContainText('Bambu Studio launch requested for testImage_');

    const heartbeat = await page.evaluate(() => {
        clearInterval(window.__BAMBU_HEARTBEAT_TIMER__);
        return window.__BAMBU_HEARTBEAT__;
    });
    expect(heartbeat.maxGap).toBeLessThan(2_500);

    const protocolCalls = await page.evaluate(() => window.__GENESIS_BAMBU_PROTOCOL_CALLS__);
    expect(protocolCalls).toHaveLength(1);
    expect(protocolCalls[0]).toMatch(/^bambustudioopen:\/\/https?:\/\//);

    const transferUrl = protocolCalls[0].slice('bambustudioopen://'.length);
    const transferResponse = await request.get(transferUrl);
    expect(transferResponse.ok()).toBe(true);
    expect(transferResponse.headers()['content-type']).toBe('model/3mf');
    const transferBody = await transferResponse.body();
    expect(transferBody.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
});

test('logo html mode does not use oversized working-image notice', async ({ page }) => {
    await page.goto('/3d-obj');
    await page.locator('.segmented-control-tab[data-tab="logo"]').click();
    await expect(page.locator('#tab-logo')).toBeVisible();

    await page.locator('#logo-advanced-editor summary').click();
    await page.locator('#logo-html-input').fill('<div style="width:640px;height:320px;background:#111827;border-radius:40px;"></div>');
    await page.locator('#logo-html-render-btn').click();

    await expect(page.locator('#logo-html-status')).toHaveText('Ready', { timeout: 30_000 });
    await expect(page.locator('#resolution-notice')).not.toContainText('Large source detected.');
});
