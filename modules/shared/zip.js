async function normalizeZipContent(content, encoder) {
    if (content instanceof Blob) {
        return new Uint8Array(await content.arrayBuffer());
    }

    if (content instanceof Uint8Array) {
        return content;
    }

    if (content instanceof ArrayBuffer) {
        return new Uint8Array(content);
    }

    if (ArrayBuffer.isView(content)) {
        return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    }

    if (typeof content === 'string') {
        return encoder.encode(content);
    }

    return encoder.encode(String(content ?? ''));
}

// One user action must trigger only one download. Browsers can block all
// subsequent clicks, leaving a model without its colors or some layers.
export async function downloadFileSet(files, archiveName, downloadBlob) {
    const names = Object.keys(files);
    if (!names.length) throw new Error('No files to save. Choose at least one layer.');
    if (names.length === 1) {
        downloadBlob(files[names[0]], names[0]);
        return;
    }
    downloadBlob(await createZipFile(files), archiveName);
}

// Simple ZIP file creator using JSZip if available, otherwise manual implementation
export async function createZipFile(files, {
    mimeType = 'application/zip',
    onProgress,
    yieldControl
} = {}) {
    const blobType = typeof mimeType === 'string' && mimeType.trim()
        ? mimeType.trim()
        : 'application/zip';
    // Try to use JSZip if available
    if (window.JSZip) {
        const zip = new window.JSZip();
        for (const [path, content] of Object.entries(files)) {
            zip.file(path, content);
        }
        const zipData = await zip.generateAsync(
            { type: 'uint8array', compression: 'DEFLATE' },
            ({ percent }) => onProgress?.(Math.max(0, Math.min(1, percent / 100)))
        );
        onProgress?.(1);
        return new Blob([zipData], { type: blobType });
    }

    // Keep the original blobs as archive parts. Holding all decoded entries
    // plus a second contiguous archive can exhaust memory on a phone.
    const entries = Object.entries(files);
    const parts = [];
    const directory = [];
    const encoder = new TextEncoder();
    const tooLarge = () => new Error('This ZIP is too large. Try fewer files or a smaller size.');
    if (entries.length >= 0xffff) throw tooLarge();
    let offset = 0;
    let directorySize = 0;
    for (const [name, content] of entries) {
        const path = encoder.encode(name);
        const length = content instanceof Blob ? content.size : content?.byteLength;
        if (path.length > 0xffff || offset + length >= 0xffffffff) throw tooLarge();
        const bytes = await normalizeZipContent(content, encoder);
        const size = bytes.length;
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true); // version needed
        local.setUint16(6, 0x800, true); // UTF-8 names
        local.setUint16(12, 0x21, true); // 1980-01-01 (first DOS date)
        local.setUint32(14, crc32(bytes), true);
        local.setUint32(18, size, true); // stored, not compressed
        local.setUint32(22, size, true);
        local.setUint16(26, path.length, true);

        const central = new DataView(new ArrayBuffer(46));
        central.setUint32(0, 0x02014b50, true);
        central.setUint16(4, 20, true); // version made by
        new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
        central.setUint32(42, offset, true);
        parts.push(local, path, content instanceof Blob ? content : bytes);
        directory.push(central, path);
        offset += 30 + path.length + size;
        directorySize += 46 + path.length;
        if (offset + directorySize + 22 >= 0xffffffff) throw tooLarge();
        onProgress?.(0.98 * (directory.length / 2) / entries.length);
        if (yieldControl) await yieldControl();
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    const archive = new Blob([...parts, ...directory, end], { type: blobType });
    onProgress?.(1);
    return archive;
}

// CRC32 calculation
function crc32(data) {
    let crc = 0xFFFFFFFF;
    const table = getCRC32Table();
    for (let i = 0; i < data.length; i++) {
        crc = (crc >>> 8) ^ table[(crc ^ data[i]) & 0xFF];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

let crc32Table = null;
function getCRC32Table() {
    if (crc32Table) return crc32Table;
    crc32Table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        crc32Table[i] = c;
    }
    return crc32Table;
}
