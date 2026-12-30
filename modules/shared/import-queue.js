// The queue lives for the lifetime of a tool so successive drops share the same
// memory budget. Leave heavy byte reads/decoding inside the queued function.
export function createImportQueue(limit) {
    const waiting = [];
    let active = 0;

    function start() {
        if (active >= limit || !waiting.length) return;
        const { run, resolve, reject } = waiting.shift();
        active++;
        Promise.resolve().then(run).then(resolve, reject).finally(() => {
            active--;
            start();
        });
    }

    return (run) => new Promise((resolve, reject) => {
        waiting.push({ run, resolve, reject });
        start();
    });
}
