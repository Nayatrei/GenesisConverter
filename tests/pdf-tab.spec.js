const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

async function buildPdfBuffer(label, pageSizes) {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

    pageSizes.forEach(([width, height], index) => {
        const page = pdfDoc.addPage([width, height]);
        page.drawText(`${label} page ${index + 1}`, {
            x: 24,
            y: height - 44,
            size: 16,
            font,
            color: rgb(0.1, 0.12, 0.16)
        });
    });

    return Buffer.from(await pdfDoc.save());
}

async function addPdfFiles(page, files) {
    await page.locator('#pdf-file-input').setInputFiles(files);
    await expect.poll(async () => page.locator('.pdf-file-row[data-status="ready"]').count(), {
        timeout: 30_000
    }).toBe(files.length);
}

function rowFor(page, filename) {
    return page.locator('.pdf-file-row').filter({ hasText: filename });
}

test('PDF range parser handles supported syntax and validation', async ({ page }) => {
    await page.goto('/3d-obj');

    const result = await page.evaluate(async () => {
        const { parsePdfPageRange } = await import('/modules/tabs/pdf-utils.js');
        const read = (input, pageCount = 5) => parsePdfPageRange(input, pageCount);
        return {
            all: read('all').indices,
            mixed: read('1-3,5,last').indices,
            spaced: read(' 2 , last ').indices,
            duplicates: read('1,1,2,2').indices,
            empty: read('').ok,
            zero: read('0').ok,
            outOfRange: read('6').ok,
            reversed: read('3-1').ok,
            emptySegment: read('1,,2').ok,
            invalidToken: read('foo').ok,
            allMixed: read('all,2').ok
        };
    });

    expect(result).toMatchObject({
        all: [0, 1, 2, 3, 4],
        mixed: [0, 1, 2, 4],
        spaced: [1, 4],
        duplicates: [0, 1],
        empty: false,
        zero: false,
        outOfRange: false,
        reversed: false,
        emptySegment: false,
        invalidToken: false,
        allMixed: false
    });
});

test('PDF tab is registered as fifth tab and hides image import sidebar', async ({ page }) => {
    await page.goto('/3d-obj');

    await expect(page.locator('.segmented-control-tab .workspace-tab-title')).toHaveText([
        'Bambu 3D',
        'Logo',
        'Raster',
        'Bulk',
        'PDF',
        'Annotate',
    ]);
    await page.locator('.segmented-control-tab[data-tab="pdf"]').click();

    await expect(page.locator('#tab-pdf')).toBeVisible();
    await expect(page.locator('#sidebar-import-section')).toBeHidden();
    await expect(page.locator('#sidebar-adjust-section')).toBeHidden();
    await expect(page.locator('#original-image-panel')).toBeHidden();
    await expect(page.locator('#pdf-merge-btn')).toBeDisabled();
    await expect(page.locator('#pdf-guided-shell')).toBeVisible();
    await expect(page.locator('.pdf-step-button[data-pdf-step="1"]')).toHaveClass(/active/);
    await expect(page.locator('#pdf-step-arrange')).toBeVisible();
    await expect(page.locator('#pdf-step-finish')).toBeHidden();
    await expect(page.locator('#pdf-step-review')).toBeHidden();
});

test('PDF combine can jump to export and back without changing the document or opening the name input', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto('/pdf');
    await page.locator('[data-pdf-task="combine"]').click();
    const shortcut = page.getByRole('link', { name: 'Go to export settings' });
    const destination = page.getByRole('heading', { name: 'PDF export settings' });
    const outputName = page.getByRole('textbox', { name: 'Output name' });
    const save = page.getByRole('button', { name: 'Save combined PDF' });
    await expect(shortcut).toBeHidden();

    await addPdfFiles(page, [
        { name: 'chapter-one.pdf', mimeType: 'application/pdf', buffer: await buildPdfBuffer('One', [[420, 300], [380, 290]]) },
        { name: 'chapter-two.pdf', mimeType: 'application/pdf', buffer: await buildPdfBuffer('Two', [[410, 320]]) }
    ]);
    await shortcut.focus();
    await page.keyboard.press('Enter');
    await expect(destination).toBeFocused();
    await expect(save).toBeInViewport();
    await expect(page.locator('[data-pdf-step="1"]')).toHaveAttribute('aria-current', 'step');
    await page.keyboard.press('Tab');
    await expect(outputName).toBeFocused();

    await page.getByRole('link', { name: 'Back to selected pages' }).click();
    await expect(shortcut).toBeFocused();
    await expect(page.locator('#pdf-page-count')).toHaveText('3');
    await expect(page).toHaveURL(/\/pdf$/);
    await page.getByRole('button', { name: 'Clear selection' }).click();
    await expect(shortcut).toBeHidden();
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(shortcut).toBeVisible();
    await page.locator('[data-pdf-task="pdf-images"]').click();
    await expect(shortcut).toBeHidden();
    await expect(destination).toBeHidden();
});

test('tab slugs support direct visits and browser history', async ({ page }) => {
    await page.goto('/bulk');
    await expect(page).toHaveURL(/\/bulk$/);
    await expect(page.locator('.segmented-control-tab[data-tab="bulk"]')).toHaveClass(/active/);
    await expect(page.locator('#tab-bulk')).toBeVisible();

    await page.locator('.segmented-control-tab[data-tab="pdf"]').click();
    await expect(page).toHaveURL(/\/pdf$/);
    await expect(page.locator('#tab-pdf')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/bulk$/);
    await expect(page.locator('.segmented-control-tab[data-tab="bulk"]')).toHaveClass(/active/);
    await expect(page.locator('#tab-bulk')).toBeVisible();
});

test('Bambu 3D clean URL opens the named 3D entrypoint', async ({ page }) => {
    await page.goto('/3d-obj');
    await expect(page).toHaveURL(/\/3d-obj$/);
    await expect(page.locator('.segmented-control-tab[data-tab="svg"]')).toHaveClass(/active/);
});

test('PDF guided finish arranges, rotates, finishes, reviews, and downloads output', async ({ page }) => {
    const alphaPdf = await buildPdfBuffer('alpha', [[210, 211], [220, 221]]);
    const betaPdf = await buildPdfBuffer('beta', [[310, 311], [320, 321], [330, 331]]);

    await page.goto('/3d-obj');
    await page.locator('.segmented-control-tab[data-tab="pdf"]').click();
    await addPdfFiles(page, [
        {
            name: 'alpha.pdf',
            mimeType: 'application/pdf',
            buffer: alphaPdf
        },
        {
            name: 'beta.pdf',
            mimeType: 'application/pdf',
            buffer: betaPdf
        }
    ]);

    await expect(page.locator('#pdf-file-count')).toHaveText('2');
    await expect(page.locator('#pdf-page-count')).toHaveText('5');
    await expect(page.locator('#pdf-merge-btn')).toBeEnabled();

    await rowFor(page, 'alpha.pdf').locator('.pdf-range-input').fill('9');
    await expect(rowFor(page, 'alpha.pdf').locator('.pdf-row-error')).toContainText('between 1 and 2');
    await expect(page.locator('#pdf-merge-btn')).toBeDisabled();

    await rowFor(page, 'alpha.pdf').locator('.pdf-range-input').fill('2,1');
    await expect(rowFor(page, 'alpha.pdf').locator('.pdf-row-error')).toBeHidden();
    await expect(page.locator('#pdf-merge-btn')).toBeEnabled();

    await rowFor(page, 'beta.pdf').locator('.pdf-range-input').fill('1,3');
    await expect(page.locator('#pdf-page-count')).toHaveText('4');

    const alphaPreview = page.locator('.pdf-preview-card').filter({ hasText: 'alpha.pdf' });
    await alphaPreview.locator('.pdf-thumb[data-page="0"] .pdf-thumb-preview').click();
    await page.locator('#pdf-rotate-right-btn').click();

    await rowFor(page, 'beta.pdf').locator('[data-action="move-up"]').click();
    await expect(rowFor(page, 'beta.pdf').locator('.pdf-range-input')).toBeFocused();
    await page.locator('#pdf-output-name').fill('combined-check.pdf');

    await page.getByRole('button', { name: 'Add finishing (optional)', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#pdf-step-finish')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Finishing tools' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('tab', { name: 'Signature' })).toBeFocused();
    await expect(page.locator('#pdf-finish-page-label')).toContainText('Output');

    await page.locator('#pdf-signature-enabled').locator('..').click();
    await expect(page.locator('#pdf-signature-enabled')).toBeChecked();
    await page.locator('#pdf-signature-text').fill('테스트 서명');
    await page.locator('#pdf-signature-apply-to').selectOption('last');

    await page.locator('[data-pdf-finish-tool="stamp"]').click();
    await page.locator('#pdf-stamp-enabled').locator('..').click();
    await expect(page.locator('#pdf-stamp-enabled')).toBeChecked();
    await page.locator('#pdf-stamp-text').selectOption('APPROVED');
    await page.locator('#pdf-stamp-apply-to').selectOption('all');

    await page.locator('[data-pdf-finish-tool="numbers"]').click();
    await page.locator('#pdf-page-numbers-enabled').locator('..').click();
    await expect(page.locator('#pdf-page-numbers-enabled')).toBeChecked();
    await page.locator('#pdf-page-number-format').selectOption('page-total');

    await page.locator('#pdf-next-btn').click();
    await expect(page.locator('#pdf-step-review')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Review the finished document' })).toBeFocused();
    await expect(page.locator('#pdf-review-page-count')).toHaveText('4');
    await expect(page.locator('#pdf-review-edit-count')).toHaveText('3');
    await expect(page.locator('#pdf-merge-btn')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#pdf-merge-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('combined-check.pdf');

    const downloadPath = await download.path();
    const mergedDoc = await PDFDocument.load(fs.readFileSync(downloadPath));
    const pageSizes = mergedDoc.getPages().map((pdfPage) => [
        Math.round(pdfPage.getWidth()),
        Math.round(pdfPage.getHeight())
    ]);
    const rotations = mergedDoc.getPages().map((pdfPage) => pdfPage.getRotation().angle);

    expect(mergedDoc.getPageCount()).toBe(4);
    expect(pageSizes).toEqual([
        [310, 311],
        [330, 331],
        [220, 221],
        [210, 211]
    ]);
    expect(rotations).toEqual([0, 0, 0, 90]);

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const renderedDocument = await pdfjs.getDocument({
        data: new Uint8Array(fs.readFileSync(downloadPath)),
        isEvalSupported: false,
        disableWorker: true
    }).promise;
    const extractedText = [];
    for (let pageNumber = 1; pageNumber <= renderedDocument.numPages; pageNumber += 1) {
        const pdfPage = await renderedDocument.getPage(pageNumber);
        const text = await pdfPage.getTextContent();
        extractedText.push(text.items.map((item) => item.str).join(' '));
    }
    await renderedDocument.destroy();

    expect(extractedText.every((text) => text.includes('APPROVED'))).toBe(true);
    expect(extractedText[0]).toContain('Page 1 of 4');
    expect(extractedText[3]).toContain('Page 4 of 4');
});
