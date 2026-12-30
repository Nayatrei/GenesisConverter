// Real local files: examples use exactly the same import and export paths as a user's files.
import { makeExampleImage } from '../shared/example-art.js?v=r-98cf678db3f60f95';

function makeNote(title, copy, mint) {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = mint ? '#e1f1e9' : '#fff2d4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = mint ? '#194d41' : '#632432';
    ctx.font = 'bold 105px sans-serif';
    ctx.fillText(title, 120, 300);
    ctx.font = '62px sans-serif';
    ctx.fillText(copy, 120, 435);
    ctx.fillRect(120, 525, 1360, 6);
    ctx.font = 'bold 44px sans-serif';
    ctx.fillText('Genesis Editor', 120, 930);
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
        if (blob) resolve(new File([blob], 'example-note.jpg', { type: blob.type }));
        else reject(new Error('The example could not open.'));
    }, 'image/jpeg', 0.98));
}

export async function makePdfExamples(task, getPdfLib) {
    if (task === 'images-pdf') return Promise.all([makeExampleImage(), makeExampleImage(1)]);
    const notes = [
        ['Garden club', 'Meet by the big oak tree at noon.'],
        ['What to bring', 'Bring a hat and a water bottle.']
    ];
    if (task === 'ocr') return [await makeNote(...notes[0], false)];
    const { PDFDocument } = await getPdfLib();
    const files = [];
    const separate = task === 'combine';
    let doc = await PDFDocument.create();
    for (const [i, note] of notes.entries()) {
        const file = await makeNote(...note, i === 1);
        const photo = await doc.embedJpg(await file.arrayBuffer());
        const page = doc.addPage([600, 405]);
        page.drawImage(photo, { x: 0, y: 0, width: 600, height: 405 });
        if (separate || i === notes.length - 1) {
            const name = separate ? (i ? 'example-supplies.pdf' : 'example-meeting.pdf') : 'example-garden.pdf';
            files.push(new File([await doc.save()], name, { type: 'application/pdf' }));
            if (i === 0) doc = await PDFDocument.create();
        }
    }
    return files;
}
