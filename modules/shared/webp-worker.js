import createEncoder from '../../vendor/webp/codec/enc/webp_enc.js?v=r-ac19e77e4db35e6f';
import { defaultOptions } from '../../vendor/webp/meta.js?v=r-ac19e77e4db35e6f';

let encoder;
self.onmessage = async ({ data: { id, pixels, width, height, quality } }) => {
    try {
        encoder ??= createEncoder({
            locateFile(path) {
                const url = new URL('../../vendor/webp/codec/enc/' + path, import.meta.url);
                url.search = new URL(import.meta.url).search;
                return url.href;
            }
        });
        const codec = await encoder;
        const encoded = codec.encode(pixels, width, height, {
            ...defaultOptions,
            quality: Math.round(quality * 100),
            low_memory: 1
        });
        if (!encoded?.length) throw new Error('Empty WebP output');
        self.postMessage({ id, blob: new Blob([encoded], { type: 'image/webp' }) });
    } catch {
        self.postMessage({ id });
    }
};
