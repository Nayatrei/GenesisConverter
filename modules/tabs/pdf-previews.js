import { createImportQueue } from '../shared/import-queue.js?v=r-563b2ec774fd0b80';

// Only rasterize the pages a person is looking at. Never keep a PDF worker
// open just because a document is in the list.
export const PREVIEW_GROUP_SIZE = 6;
const CACHE_LIMIT = 24;

export const localPdfFonts = {
    cMapUrl: new URL('../../vendor/pdfjs/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('../../vendor/pdfjs/standard_fonts/', import.meta.url).href
};

export function createPagePreviews({ getPdfJs, isCurrent, onChange }) {
    const enqueue = createImportQueue(2);
    const pending = new WeakSet();
    const key = (item, index) => index + ':' + (item.pageRotations[index] || 0);
    const missing = item => [...item.previewPages].filter(i => !item.thumbs.has(key(item, i)));

    async function renderPage(doc, item, i) {
        const version = key(item, i);
        const page = await doc.getPage(i + 1);
        const canvas = document.createElement('canvas');
        try {
            const base = page.getViewport({ scale: 1 });
            item.pageSizes[i] = { width: base.width, height: base.height };
            const longest = item.pageCount <= 2 ? 640 : 480;
            const scale = longest / Math.max(base.width, base.height, 1);
            const rotation = (page.rotate + (item.pageRotations[i] || 0)) % 360;
            const viewport = page.getViewport({ scale, rotation });
            canvas.width = Math.max(1, Math.ceil(viewport.width));
            canvas.height = Math.max(1, Math.ceil(viewport.height));
            const context = canvas.getContext('2d', { alpha: false });
            if (!context) throw new Error('Page preview unavailable.');
            // Print skips animation-frame scheduling while the tab is hidden.
            await page.render({ canvasContext: context, viewport, intent: 'print' }).promise;
            if (version === key(item, i)) {
                item.thumbs.set(version, canvas.toDataURL('image/jpeg', 0.9));
            }
        } finally {
            canvas.width = canvas.height = 0;
            page.cleanup();
        }
    }

    async function fill(item) {
        if (!isCurrent(item) || !missing(item).length) return;
        let task;
        try {
            const pdfjs = await getPdfJs();
            if (!isCurrent(item)) return;
            task = pdfjs.getDocument({
                data: item.bytes.slice(), ...localPdfFonts,
                isEvalSupported: false, disableAutoFetch: true, disableStream: true
            });
            const doc = await task.promise;
            // A turn or a new page range supersedes the previous queue.
            while (isCurrent(item)) {
                const [index] = missing(item);
                if (index == null) break;
                const version = key(item, index);
                try {
                    await renderPage(doc, item, index);
                } catch {
                    item.thumbs.set(version, null);
                }
                if (isCurrent(item) && item.previewPages.has(index)) onChange(item, index);
                while (item.thumbs.size > CACHE_LIMIT) item.thumbs.delete(item.thumbs.keys().next().value);
            }
        } catch {
            if (!isCurrent(item)) return;
            for (const index of missing(item)) {
                item.thumbs.set(key(item, index), null);
                onChange(item, index);
            }
        } finally {
            if (task) await task.destroy().catch(() => {});
        }
    }

    function schedule(item) {
        if (pending.has(item) || !isCurrent(item) || !missing(item).length) return;
        pending.add(item);
        void enqueue(() => fill(item)).finally(() => {
            pending.delete(item);
            // A request may arrive during worker shutdown.
            if (isCurrent(item) && missing(item).length) schedule(item);
        });
    }

    return {
        request(item, indices) {
            item.previewPages = new Set(indices);
            schedule(item);
        },
        get(item, index) {
            return item.thumbs.get(key(item, index));
        }
    };
}
