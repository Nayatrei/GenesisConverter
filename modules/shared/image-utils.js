import { TRANSPARENT_ALPHA_CUTOFF } from '../config.js?v=r-98cf678db3f60f95';

/**
 * Returns true if any pixel in imageData has alpha <= TRANSPARENT_ALPHA_CUTOFF.
 */
export function hasTransparentPixels(imageData) {
    const data = imageData.data;
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] <= TRANSPARENT_ALPHA_CUTOFF) return true;
    }
    return false;
}

/**
 * Marks pixels in quantizedData that are transparent in the original imageData.
 */
export function markTransparentPixels(quantizedData, imageData) {
    const width = imageData.width;
    const height = imageData.height;
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            const alpha = data[idx + 3];
            if (alpha <= TRANSPARENT_ALPHA_CUTOFF) {
                quantizedData.array[y + 1][x + 1] = -1;
            }
        }
    }
}

/**
 * Removes transparent colors from the quantized palette and remaps indices.
 * Returns true if any colors were removed.
 */
export function stripTransparentPalette(quantizedData) {
    if (!quantizedData || !Array.isArray(quantizedData.palette) || !Array.isArray(quantizedData.array)) {
        return false;
    }

    const mapping = new Array(quantizedData.palette.length).fill(-1);
    const newPalette = [];

    quantizedData.palette.forEach((color, index) => {
        const alpha = Number.isFinite(color.a) ? color.a : 255;
        if (alpha <= TRANSPARENT_ALPHA_CUTOFF) {
            mapping[index] = -1;
        } else {
            mapping[index] = newPalette.length;
            newPalette.push({ r: color.r, g: color.g, b: color.b, a: 255 });
        }
    });

    if (newPalette.length === quantizedData.palette.length) return false;

    for (let y = 0; y < quantizedData.array.length; y++) {
        const row = quantizedData.array[y];
        for (let x = 0; x < row.length; x++) {
            const idx = row[x];
            if (idx >= 0) {
                row[x] = mapping[idx];
            }
        }
    }

    quantizedData.palette = newPalette;
    return true;
}

// Tracer sampling may average a flat fill with the background, even when
// every real fill fits on the printer. Keep exact source swatches when
// they explain almost the entire drawing; leave photos to the quantizer.
function flatArtworkColors(imageData, options) {
    const data = imageData.data;
    const counts = new Map();
    let visible = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] <= TRANSPARENT_ALPHA_CUTOFF) continue;
        visible++;
        if (data[i + 3] !== 255) continue;
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(key, (counts.get(key) || 0) + 1);
        if (counts.size > 4096) return null;
    }
    if (!visible) return null;
    const threshold = Math.max(1, visible * options.mincolorratio);
    const palette = [];
    let explained = 0;
    for (const [key, count] of counts) {
        if (count < threshold) continue;
        palette.push({ r: key >> 16, g: (key >> 8) & 255, b: key & 255 });
        if (palette.length > options.numberofcolors) return null;
        explained += count;
    }
    return explained >= visible * 0.98 && (palette.length >= 2 || counts.size === 1) ? palette : null;
}

export function quantizeArtwork(imageData, options, tracer) {
    const colors = flatArtworkColors(imageData, options);
    if (colors) return quantizeImageDataToFixedPalette(imageData, colors);

    const quantized = tracer.colorquantization(imageData, options);
    if (!quantized?.palette) throw new Error('Color analysis failed.');
    if (hasTransparentPixels(imageData)) {
        markTransparentPixels(quantized, imageData);
        stripTransparentPalette(quantized);
    } else {
        quantized.palette.forEach(color => { color.a = 255; });
    }
    return quantized;
}

function getColorDistanceSquared(a, b) {
    const dr = (a.r ?? 0) - (b.r ?? 0);
    const dg = (a.g ?? 0) - (b.g ?? 0);
    const db = (a.b ?? 0) - (b.b ?? 0);
    return dr * dr + dg * dg + db * db;
}

/**
 * Quantizes imageData directly onto a fixed palette.
 * Returns an ImageTracer-style array with a 1px border.
 */
export function quantizeImageDataToFixedPalette(imageData, targetColors) {
    if (!imageData || !Number.isFinite(imageData.width) || !Number.isFinite(imageData.height)) {
        return null;
    }

    const normalizedTargets = (Array.isArray(targetColors) ? targetColors : [])
        .filter((color) => color && Number.isFinite(color.r) && Number.isFinite(color.g) && Number.isFinite(color.b))
        .map((color) => ({
            r: Math.max(0, Math.min(255, Math.round(color.r))),
            g: Math.max(0, Math.min(255, Math.round(color.g))),
            b: Math.max(0, Math.min(255, Math.round(color.b))),
            a: 255
        }));

    if (!normalizedTargets.length) return null;

    const width = imageData.width;
    const height = imageData.height;
    const array = Array.from({ length: height + 2 }, () => new Array(width + 2).fill(-1));
    const usedTargetIndices = new Set();
    const source = imageData.data;

    for (let y = 0; y < height; y++) {
        const row = array[y + 1];
        for (let x = 0; x < width; x++) {
            const pixelIndex = ((y * width) + x) * 4;
            if (source[pixelIndex + 3] <= TRANSPARENT_ALPHA_CUTOFF) {
                row[x + 1] = -1;
                continue;
            }

            let bestTargetIndex = 0;
            let bestDistance = Number.POSITIVE_INFINITY;
            for (let targetIndex = 0; targetIndex < normalizedTargets.length; targetIndex++) {
                const target = normalizedTargets[targetIndex];
                const dr = source[pixelIndex] - target.r;
                const dg = source[pixelIndex + 1] - target.g;
                const db = source[pixelIndex + 2] - target.b;
                const distance = dr * dr + dg * dg + db * db;
                if (distance < bestDistance) {
                    bestDistance = distance;
                    bestTargetIndex = targetIndex;
                    if (distance === 0) break;
                }
            }

            row[x + 1] = bestTargetIndex;
            usedTargetIndices.add(bestTargetIndex);
        }
    }

    if (!usedTargetIndices.size) {
        return {
            palette: [],
            array
        };
    }

    const compactTargetIndices = Array.from(usedTargetIndices).sort((a, b) => a - b);
    const remap = new Map(compactTargetIndices.map((targetIndex, compactIndex) => [targetIndex, compactIndex]));
    const palette = compactTargetIndices.map((targetIndex) => normalizedTargets[targetIndex]);

    for (let y = 0; y < array.length; y++) {
        const row = array[y];
        for (let x = 0; x < row.length; x++) {
            if (row[x] >= 0) {
                row[x] = remap.get(row[x]) ?? -1;
            }
        }
    }

    return { palette, array };
}

/**
 * Collapses an existing quantized palette onto a fixed set of target colors.
 * Transparent pixels remain mapped to -1 in quantizedData.array.
 */
export function remapQuantizedPaletteToColors(quantizedData, targetColors) {
    if (!quantizedData || !Array.isArray(quantizedData.palette) || !Array.isArray(quantizedData.array)) {
        return false;
    }

    const normalizedTargets = (Array.isArray(targetColors) ? targetColors : [])
        .filter((color) => color && Number.isFinite(color.r) && Number.isFinite(color.g) && Number.isFinite(color.b))
        .map((color) => ({
            r: Math.max(0, Math.min(255, Math.round(color.r))),
            g: Math.max(0, Math.min(255, Math.round(color.g))),
            b: Math.max(0, Math.min(255, Math.round(color.b))),
            a: 255
        }));

    if (!normalizedTargets.length) return false;

    const paletteToTarget = quantizedData.palette.map((color) => {
        let bestTargetIndex = 0;
        let bestDistance = Number.POSITIVE_INFINITY;

        normalizedTargets.forEach((target, targetIndex) => {
            const distance = getColorDistanceSquared(color, target);
            if (distance < bestDistance) {
                bestDistance = distance;
                bestTargetIndex = targetIndex;
            }
        });

        return bestTargetIndex;
    });

    const usedTargetIndices = [];
    paletteToTarget.forEach((targetIndex) => {
        if (!usedTargetIndices.includes(targetIndex)) {
            usedTargetIndices.push(targetIndex);
        }
    });

    const targetToCompact = new Map();
    const compactPalette = usedTargetIndices.map((targetIndex, compactIndex) => {
        targetToCompact.set(targetIndex, compactIndex);
        return normalizedTargets[targetIndex];
    });

    for (let y = 0; y < quantizedData.array.length; y++) {
        const row = quantizedData.array[y];
        for (let x = 0; x < row.length; x++) {
            const paletteIndex = row[x];
            if (paletteIndex >= 0) {
                const targetIndex = paletteToTarget[paletteIndex];
                row[x] = targetToCompact.get(targetIndex) ?? -1;
            }
        }
    }

    quantizedData.palette = compactPalette;
    return true;
}
