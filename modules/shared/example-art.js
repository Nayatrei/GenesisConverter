// A flat, three-color version of the print shown on the workbench. This
// creates a real input file, so every control and download works as usual.
export async function makeExampleImage(variant = 0) {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    const [base, rim, leaves] = [
        ['#262227', '#CE8725', '#FFF0C2'],
        ['#1C4050', '#60B7A5', '#FFEDCB']
    ][variant];
    ctx.translate(400, 400);
    const arch = new Path2D('M-350 350 V55 Q-350 -213 0 -350 Q350 -213 350 55 V350 Z');
    for (const [scale, color] of [[1, base], [.90, rim], [.80, base]]) {
        ctx.save();
        ctx.scale(scale, scale);
        ctx.fillStyle = color;
        ctx.fill(arch);
        ctx.restore();
    }
    ctx.fillStyle = leaves;
    ctx.fill(new Path2D('M0 102 Q-142 -22 0 -187 Q142 -22 0 102 Z'));
    for (const dir of [1, -1]) {
        ctx.save();
        ctx.scale(dir, 1);
        ctx.fill(new Path2D('M13 166 Q57 -6 229 55 Q176 210 13 166 Z'));
        ctx.restore();
    }
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
        if (!blob) return reject(new Error('Could not create the example. Choose a picture from your device.'));
        const name = variant ? 'mint-leaf.png' : 'gold-leaf.png';
        resolve(new File([blob], name, { type: 'image/png' }));
    }, 'image/png'));
}
