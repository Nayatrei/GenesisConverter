/** Mount shared controls inside the main workflow, never in a side panel.
 * Moving the bound nodes once preserves values, listeners and native inputs.
 * Raster, Bulk, Logo and all export controls stay in their own tool markup. */
export function mountStageLayout() {
    if (!document.body.classList.contains('immersive-stage')) return;
    for (const [hostId, ids] of [
        ['workspace-source-controls', ['sidebar-import-section']],
        ['workspace-model-controls', ['sidebar-adjust-section', 'sidebar-primary-footer']]
    ]) {
        const host = document.getElementById(hostId);
        if (!host) continue;
        for (const id of ids) {
            const control = document.getElementById(id);
            if (control) host.append(control);
        }
    }
    document.getElementById('stage-control-source')?.remove();
}

const imageEntryCases = new Set(['raster', 'annotate', 'bulk']);

/** A shared input can be collapsible for one tool and always open for another.
 * Preserve the collapsible cases' choice by tool, never on the input itself. */
export function createSourceDisclosure() {
    const button = document.querySelector('#sidebar-import-section > button[aria-controls="sidebar-import-content"]');
    const body = document.getElementById('sidebar-import-content');
    const openByCase = new Map();
    let activeCase = null;

    button?.addEventListener('click', () => {
        if (activeCase && !imageEntryCases.has(activeCase)) {
            openByCase.set(activeCase, button.getAttribute('aria-expanded') === 'true');
        }
    });

    return (tool) => {
        activeCase = tool;
        if (!button || !body) return;
        const open = imageEntryCases.has(tool) || (openByCase.get(tool) ?? true);
        button.classList.toggle('expanded', open);
        button.setAttribute('aria-expanded', String(open));
        body.inert = !open;
        body.style.maxHeight = open ? 'none' : '0';
    };
}
