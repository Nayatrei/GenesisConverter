const { readFile } = require('node:fs/promises');
const { crc32, inflateRawSync } = require('node:zlib');
const assert = require('node:assert/strict');

// Read the actual directory and every entry, independently of the app's writer.
function unpackZip(bytes) {
    const end = bytes.lastIndexOf(Buffer.from('504b0506', 'hex'));
    assert.ok(end >= 0, 'Missing ZIP directory');
    const count = bytes.readUInt16LE(end + 10);
    let pos = bytes.readUInt32LE(end + 16);
    const files = new Map();
    for (let i = 0; i < count; i++) {
        assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
        const offset = bytes.readUInt32LE(pos + 42);
        assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
        const length = bytes.readUInt16LE(pos + 28);
        const filename = bytes.toString('utf8', pos + 46, pos + 46 + length);
        assert.equal(bytes.toString('utf8', offset + 30, offset + 30 + bytes.readUInt16LE(offset + 26)), filename);
        assert.ok(!files.has(filename), 'Duplicate ZIP entry: ' + filename);
        const start = offset + 30 + length + bytes.readUInt16LE(offset + 28);
        const data = bytes.subarray(start, start + bytes.readUInt32LE(pos + 20));
        const body = bytes.readUInt16LE(pos + 10) === 8 ? inflateRawSync(data) : data;
        assert.equal(body.length, bytes.readUInt32LE(pos + 24));
        if (crc32) assert.equal(crc32(body), bytes.readUInt32LE(pos + 16));
        files.set(filename, body);
        pos += 46 + length + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    }
    return files;
}

async function exportLayerStls(page, buttonSelector, count) {
    const { openStudioTool } = require('./maker-studio');
    await openStudioTool(page, buttonSelector.startsWith('#logo-') ? 'logo' : 'svg', 'Export');
    const button = page.locator(buttonSelector);
    await button.evaluate(node => { node.closest('details').open = true; });
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const bytes = await readFile(await download.path());
    const name = download.suggestedFilename();
    assert.match(name, count === 1 ? /\.stl$/ : /_STL\.zip$/);
    const files = count === 1 ? new Map([[name, bytes]]) : unpackZip(bytes);
    assert.equal(files.size, count);
    const layers = [];
    for (const [filename, buffer] of files) {
        const match = filename.match(/_L(\d+)_.*\.stl$/);
        assert.ok(match, 'Expected STL layer number');
        assert.equal(buffer.length, 84 + 50 * buffer.readUInt32LE(80));
        layers[Number(match[1])] = { filename, buffer };
    }
    assert.equal(layers.filter(Boolean).length, count);
    assert.equal(layers.length, count);
    return layers;
}

module.exports = { unpackZip, exportLayerStls };
