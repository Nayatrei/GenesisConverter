// This module loads on export only. Reuse the encoder across ZIP entries,
// but release its WASM heap after the last image rather than retaining it.
let worker;
let idleTimer;
let lastId = 0;
const pending = new Map();

function stop() {
    worker?.terminate();
    worker = null;
    clearTimeout(idleTimer);
    for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('Could not save this WebP. Try a smaller size or choose PNG.'));
    }
    pending.clear();
}

function start() {
    const instance = new Worker(new URL('./webp-worker.js?v=r-563b2ec774fd0b80', import.meta.url), { type: 'module' });
    instance.onerror = () => { if (worker === instance) stop(); };
    instance.onmessage = ({ data: { id, blob } }) => {
        const request = pending.get(id);
        if (!request) return;
        if (!blob?.size) return stop();
        clearTimeout(request.timer);
        pending.delete(id);
        request.resolve(blob);
        if (!pending.size) idleTimer = setTimeout(stop, 12000);
    };
    return instance;
}

export function encodeWebp(canvas, quality = 0.9) {
    const { width, height } = canvas;
    const { data: pixels } = canvas.getContext('2d').getImageData(0, 0, width, height);
    clearTimeout(idleTimer);
    worker ??= start();
    return new Promise((resolve, reject) => {
        const id = ++lastId;
        pending.set(id, { resolve, reject, timer: setTimeout(stop, 60000) });
        try {
            worker.postMessage({ id, pixels, width, height, quality }, [pixels.buffer]);
        } catch {
            stop();
        }
    });
}
