// Show the colored face of the printable meshes when a device can't draw WebGL.
// Reuse each layer's XY outline across height, selection and viewport changes.
const faces = new WeakMap();

function projectedFace(geometry) {
    if (faces.has(geometry)) return faces.get(geometry);
    const path = new Path2D();
    const points = geometry.getAttribute('position');
    const index = geometry.index;
    const count = index?.count ?? points.count;
    for (let i = 0; i + 2 < count; i += 3) {
        const a = index ? index.getX(i) : i;
        const b = index ? index.getX(i + 1) : i + 1;
        const c = index ? index.getX(i + 2) : i + 2;
        const x = points.getX(a), y = points.getY(a);
        const bx = points.getX(b), by = points.getY(b);
        const cx = points.getX(c), cy = points.getY(c);
        // Only the upper surfaces. Side walls project to lines. Drawing all
        // triangles as one path avoids hairline seams between adjacent faces.
        if ((bx - x) * (cy - y) - (cx - x) * (by - y) <= 0) continue;
        path.moveTo(x, y);
        path.lineTo(bx, by);
        path.lineTo(cx, cy);
        path.closePath();
    }
    faces.set(geometry, path);
    return path;
}

export function drawFlatModel(canvas, preview) {
    const bounds = preview.lastActualBounds;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!bounds?.isValid || !preview.lastGeometryBundle) return;

    const fit = 0.9 * Math.min(canvas.width / bounds.width, canvas.height / bounds.depth);
    if (!Number.isFinite(fit) || fit <= 0) return;
    context.save();
    context.translate(canvas.width / 2, canvas.height / 2);
    context.scale(fit, -fit);
    context.translate(-bounds.centerX, -bounds.centerY);
    context.scale(preview.group.scale.x, preview.group.scale.y);
    // The bundle puts the backing first, including for face-down prints.
    for (const [id, layer] of preview.lastGeometryBundle.layers) {
        const mesh = preview.layerMeshes.get(id);
        if (!mesh?.visible) continue;
        context.globalAlpha = mesh.material.opacity;
        context.fillStyle = '#' + layer.hex;
        context.fill(projectedFace(layer.geometry));
    }
    context.restore();
}
