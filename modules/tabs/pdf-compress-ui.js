import { compressPdf } from './pdf-compression.js?v=r-563b2ec774fd0b80';
import { sanitizePdfFilename } from './pdf-utils.js?v=r-563b2ec774fd0b80';

const MODES = new Set(['optimize', 'simplify', 'rasterize']);
const PRESETS = new Set(['high', 'balanced', 'small']);
const MAX_INPUT_BYTES = 100_000_000;
const MODE_LABELS = { optimize: 'Standard', simplify: 'Flattened', rasterize: 'Image-only' };
const PRESET_LABELS = { high: 'High quality', balanced: 'Balanced', small: 'Smaller file' };

function formatCompressionBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1000) return `${bytes} B`;
    if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(2)} KB`;
    return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function setMeasuredBytes(element, bytes) {
    if (!element) return;
    element.textContent = formatCompressionBytes(bytes);
    element.title = `${bytes.toLocaleString('en-US')} bytes (decimal units)`;
}

/** One local job at a time; no document bytes are stored in shared app state. */
export function createPdfCompressionController({ state, elements, downloadBlob, compress = compressPdf }) {
    const ui = elements?.pdf || {};
    const listeners = [];
    const downloadUrls = new Map();
    let disposed = false;
    let bound = false;
    let generation = 0;
    let activeJob = null;
    let queuedGeneration = null;
    let resultBlob = null;

    state.pdf ||= {};
    state.pdf.compression ||= {
        file: null, mode: 'simplify', preset: 'balanced',
        status: 'idle', progress: 0, message: '', result: null
    };
    const model = state.pdf.compression;
    if (!MODES.has(model.mode)) model.mode = 'simplify';
    if (!PRESETS.has(model.preset)) model.preset = 'balanced';

    function listen(target, event, callback) {
        if (!target?.addEventListener) return;
        target.addEventListener(event, callback);
        listeners.push([target, event, callback]);
    }

    function invalidate() {
        generation += 1;
        queuedGeneration = null;
        activeJob?.abort.abort();
        resultBlob = null;
        model.result = null;
        model.progress = 0;
    }

    function setFiles(fileList) {
        if (disposed) return;
        const files = Array.from(fileList || []);
        if (!files.length) return;
        invalidate();
        model.file = null;
        const file = files[0];
        if (files.length !== 1 || !(file?.type === 'application/pdf' || /\.pdf$/i.test(file?.name || ''))) {
            model.status = 'error';
            model.message = 'Choose one PDF file at a time.';
        } else if (!file.size || file.size > MAX_INPUT_BYTES) {
            model.status = 'error';
            model.message = `Choose a non-empty PDF up to ${formatCompressionBytes(MAX_INPUT_BYTES)}. Large documents can exceed browser memory.`;
        } else {
            model.file = file;
            model.status = 'ready';
        }
        render();
        queueCalculation();
    }

    function changeOption(key, value) {
        const accepted = key === 'mode' ? MODES : PRESETS;
        if (!accepted.has(value) || model[key] === value || disposed) return;
        invalidate();
        model[key] = value;
        model.status = model.file ? 'ready' : 'idle';
        model.message = '';
        render();
        queueCalculation();
    }

    function canCalculate() {
        return Boolean(model.file);
    }

    function queueCalculation() {
        if (disposed || !model.file) return;
        queuedGeneration = generation;
        model.status = activeJob ? 'queued' : 'working';
        model.message = activeJob
            ? 'Finishing the previous calculation. Your new settings are queued.'
            : 'Reading PDF…';
        render();
        if (!activeJob) {
            const owner = queuedGeneration;
            queuedGeneration = null;
            void calculate(owner);
        }
    }

    function render() {
        const working = Boolean(activeJob);
        const ready = canCalculate();
        const hasResult = Boolean(model.result && resultBlob);
        if (ui.compressPanel) {
            ui.compressPanel.dataset.hasFile = String(ready);
        }
        if (ui.compressFileInput) ui.compressFileInput.multiple = false;
        if (ui.compressFilename) {
            const name = model.file?.name || 'No PDF selected';
            if (ui.compressFilename.textContent !== name) ui.compressFilename.textContent = name;
        }
        if (ui.compressMode) ui.compressMode.value = model.mode;
        if (ui.compressPreset) ui.compressPreset.value = model.preset;
        if (ui.compressOptionsCurrent) {
            ui.compressOptionsCurrent.textContent = `${MODE_LABELS[model.mode]} · ${PRESET_LABELS[model.preset]}`;
        }
        if (ui.compressResultLabel) ui.compressResultLabel.textContent = `${MODE_LABELS[model.mode]} copy`;
        if (ui.compressLossNotice) {
            ui.compressLossNotice.textContent = model.mode === 'rasterize'
                ? 'Every page becomes a JPEG image. Text search, text selection, links and editable features are removed.'
                : model.mode === 'simplify'
                    ? 'A flattened viewing copy removes links and editable features.'
                    : 'Keeps supported text and links. Images may lose detail.';
        }
        if (ui.compressStartBtn) {
            ui.compressStartBtn.disabled = !ready || working || disposed;
            ui.compressStartBtn.textContent = working ? 'Calculating…' : 'Recalculate size';
        }
        if (ui.compressCancelBtn) {
            ui.compressCancelBtn.hidden = !working;
            ui.compressCancelBtn.disabled = !working || (activeJob.abort.signal.aborted && queuedGeneration !== generation);
        }
        if (ui.compressClearBtn) ui.compressClearBtn.disabled = !model.file && !working;
        if (ui.compressProgress) {
            ui.compressProgress.hidden = !working;
            ui.compressProgress.value = model.progress;
        }
        if (ui.compressStatus) {
            if (ui.compressStatus.textContent !== model.message) ui.compressStatus.textContent = model.message;
            ui.compressStatus.dataset.tone = model.status === 'error' ? 'error' : model.status === 'done' ? 'ready' : 'muted';
        }
        if (ui.compressResult) ui.compressResult.setAttribute('aria-busy', String(working));
        if (ui.compressWorkingSize) ui.compressWorkingSize.hidden = !ready || hasResult;
        if (ready && !hasResult) setMeasuredBytes(ui.compressWorkingBefore, model.file.size);
        if (ui.compressOutput) ui.compressOutput.hidden = !hasResult || working;
        if (ui.compressResultDetails) {
            ui.compressResultDetails.hidden = !hasResult || working;
            if (!hasResult) ui.compressResultDetails.open = false;
        }
        if (ui.compressDownloadBtn) ui.compressDownloadBtn.disabled = !hasResult || working;
        if (ui.compressOriginalBtn) ui.compressOriginalBtn.disabled = !model.file;
        if (ui.compressBeforeSize) {
            if (model.file) setMeasuredBytes(ui.compressBeforeSize, model.file.size);
            else { ui.compressBeforeSize.textContent = '—'; ui.compressBeforeSize.removeAttribute('title'); }
        }
        if (!hasResult) {
            if (ui.compressResultSize) {
                ui.compressResultSize.textContent = !model.file ? '—'
                    : model.status === 'working' || model.status === 'queued' ? 'Calculating…'
                        : model.status === 'error' ? 'Unavailable' : 'Not calculated';
                ui.compressResultSize.removeAttribute('title');
            }
            if (ui.compressReduction) {
                ui.compressReduction.textContent = '';
                delete ui.compressReduction.dataset.tone;
            }
            if (ui.compressPageCount) ui.compressPageCount.textContent = '';
            if (ui.compressResultNotice) ui.compressResultNotice.textContent = '';
            if (ui.compressWarnings) { ui.compressWarnings.replaceChildren(); ui.compressWarnings.hidden = true; }
            return;
        }
        const { originalBytes, outputBytes, pageCount, warnings } = model.result;
        const percent = ((originalBytes - outputBytes) / originalBytes) * 100;
        setMeasuredBytes(ui.compressResultSize, outputBytes);
        if (ui.compressReduction) {
            ui.compressReduction.textContent = percent > 0
                ? `${percent.toFixed(1)}% smaller`
                : percent < 0 ? `${Math.abs(percent).toFixed(1)}% larger — no size saving` : 'Same size — no size saving';
            ui.compressReduction.dataset.tone = percent > 0 ? 'saving' : 'neutral';
        }
        if (ui.compressPageCount) ui.compressPageCount.textContent = `${pageCount} ${pageCount === 1 ? 'page' : 'pages'}`;
        if (ui.compressResultNotice) ui.compressResultNotice.textContent = percent > 0
            ? ''
            : 'This copy is not smaller. Try another preset or keep the original.';
        if (ui.compressWarnings) {
            ui.compressWarnings.replaceChildren(...warnings.map((warning) => {
                const li = document.createElement('li');
                li.textContent = warning;
                return li;
            }));
            ui.compressWarnings.hidden = !warnings.length;
        }
    }

    async function calculate(owner) {
        if (disposed || activeJob || owner !== generation || !canCalculate()) return;
        const file = model.file;
        const mode = model.mode;
        const preset = model.preset;
        const job = { abort: new AbortController() };
        activeJob = job;
        model.status = 'working';
        model.message = 'Reading PDF…';
        render();
        const isCurrent = () => !disposed && owner === generation && !job.abort.signal.aborted;
        try {
            let bytes = new Uint8Array(await file.arrayBuffer());
            if (!isCurrent()) return;
            const result = await compress({ bytes, mode, preset, signal: job.abort.signal, onProgress(event) {
                if (!isCurrent()) return;
                const raw = typeof event === 'number' ? event : event?.progress;
                if (Number.isFinite(raw)) model.progress = Math.max(0, Math.min(100, raw <= 1 ? raw * 100 : raw));
                model.message = typeof event?.message === 'string' ? event.message : 'Reducing file size…';
                render();
            } });
            bytes = null;
            if (!isCurrent()) return;
            if (!(result?.bytes instanceof Uint8Array) || !result.bytes.byteLength || !Number.isInteger(result.pageCount) || result.pageCount < 1) {
                throw new Error('The PDF engine did not return a valid copy. Your original is unchanged.');
            }
            resultBlob = new Blob([result.bytes], { type: 'application/pdf' });
            model.result = {
                originalBytes: file.size, outputBytes: resultBlob.size, pageCount: result.pageCount,
                mode, preset, warnings: (Array.isArray(result.warnings) ? result.warnings : []).filter((item) => typeof item === 'string')
            };
            model.status = 'done';
            model.progress = 100;
            model.message = 'Size calculated. Download copy is ready.';
        } catch (error) {
            if (!isCurrent()) return;
            model.status = 'error';
            model.message = error?.name === 'AbortError' ? 'Compression stopped. Your original file is unchanged.'
                : String(error?.message || 'This PDF could not be processed. Your original file is unchanged.');
        } finally {
            if (activeJob === job) activeJob = null;
            if (!disposed) {
                render();
                if (queuedGeneration === generation) {
                    const next = queuedGeneration;
                    queuedGeneration = null;
                    void calculate(next);
                }
            }
        }
    }

    function start() {
        if (disposed || activeJob || !canCalculate()) return;
        invalidate();
        queueCalculation();
    }

    function cancel() {
        if (!activeJob || disposed) return;
        invalidate();
        model.status = model.file ? 'cancelled' : 'idle';
        model.message = 'Calculation stopped. Your original is unchanged. Use Recalculate size to try again.';
        render();
    }

    function save(blob, name) {
        if (!blob || disposed) return;
        if (typeof downloadBlob === 'function') return downloadBlob(blob, name);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
        downloadUrls.set(url, setTimeout(() => {
            URL.revokeObjectURL(url);
            downloadUrls.delete(url);
        }, 1000));
    }

    function bindEvents() {
        if (bound || disposed) return;
        bound = true;
        listen(ui.compressFileInput, 'change', () => {
            setFiles(ui.compressFileInput.files);
            ui.compressFileInput.value = '';
        });
        listen(ui.compressDropzone, 'click', () => ui.compressFileInput?.click());
        const dropTarget = ui.compressDropzone?.closest('.pdf-compress-source') || ui.compressDropzone;
        listen(dropTarget, 'dragover', (event) => {
            if (!event.dataTransfer?.types.includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
        });
        listen(dropTarget, 'drop', (event) => {
            if (!event.dataTransfer?.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            setFiles(event.dataTransfer.files);
        });
        listen(ui.compressMode, 'change', () => changeOption('mode', ui.compressMode.value));
        listen(ui.compressPreset, 'change', () => changeOption('preset', ui.compressPreset.value));
        listen(ui.compressStartBtn, 'click', start);
        listen(ui.compressCancelBtn, 'click', cancel);
        listen(ui.compressClearBtn, 'click', () => {
            invalidate(); model.file = null; model.status = 'idle'; model.message = ''; render();
            ui.compressDropzone?.focus();
        });
        listen(ui.compressDownloadBtn, 'click', () => {
            if (!resultBlob || !model.result || activeJob) return;
            const base = (model.file?.name || 'document.pdf').replace(/\.pdf$/i, '');
            save(resultBlob, sanitizePdfFilename(`${base}-${model.result.mode}-${model.result.preset}.pdf`));
        });
        listen(ui.compressOriginalBtn, 'click', () => save(model.file, sanitizePdfFilename(model.file?.name || 'original.pdf')));
        render();
    }

    return {
        bindEvents, render, setFiles, start, cancel,
        dispose() {
            if (disposed) return;
            disposed = true;
            invalidate();
            model.file = null;
            for (const [target, event, callback] of listeners) target.removeEventListener(event, callback);
            listeners.length = 0;
            for (const [url, timer] of downloadUrls) { clearTimeout(timer); URL.revokeObjectURL(url); }
            downloadUrls.clear();
        }
    };
}
