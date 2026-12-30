// The two studios share layout and input behavior, not converter state.
// Reparent the original elements once; their IDs, listeners and values stay intact.
const icons = {
    source: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m3 16 5-5 4 4 3-3 6 6M15 8h.01"/>',
    type: '<path d="M4 6V4h16v2M12 4v16m-4 0h8"/>',
    colors: '<path d="m12 3 9 5-9 5-9-5 9-5Zm9 9-9 5-9-5m18 4-9 5-9-5"/>',
    print: '<path d="M7 7V3h10v4M7 17H4a1 1 0 0 1-1-1v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7a1 1 0 0 1-1 1h-3M7 14h10v7H7zm10-4h1"/>',
    export: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>'
};

const chapters = {
    svg: {
        root: '#tab-svg',
        label: 'Bambu 3D',
        open: 'source',
        pages: {
            source: ['Image source'],
            print: ['Print settings'],
            colors: ['Colors and layers', '#svg-sidebar-controls', '.slicer-inspector-pane'],
            export: ['Export formats', '#svg-export-footer']
        },
        preview: '.slicer-canvas-pane',
        sourcePreview: '#original-image-panel',
        changeLabel: 'Choose image'
    },
    logo: {
        root: '#tab-logo',
        label: 'Logo',
        open: 'type',
        pages: {
            source: ['Logo source', '.logo-source-mode'],
            type: ['Text and style', '#logo-simple-builder', '#logo-html-width-row', '#logo-advanced-editor'],
            print: ['Print settings'],
            colors: ['Colors and layers', '#logo-sidebar-controls', '.logo-cleanup-grid', '.svg-layer-heights-card', '#logo-layers-toggle'],
            export: ['Export formats', '#logo-export-footer']
        },
        preview: '.logo-model-grid',
        sourcePreview: '.folio-logo-source-preview',
        changeLabel: 'Replace image'
    }
};

function create(tag, className, parent) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (parent) parent.append(node);
    return node;
}

function move(selector, target) {
    const node = document.querySelector(selector);
    if (node && target) target.append(node);
    return node;
}

function bringIntoView(element) {
    if (!element) return;
    if (element.closest('.maker-studio-panel') && matchMedia('(max-width: 1023px)').matches) {
        // Disclose enough of the inspector to edit, not just the heading at
        // the bottom of the screen. CSS leaves room for both sticky bars.
        element.scrollIntoView({ block: 'start', behavior: 'instant' });
        return;
    }
    const headerBottom = document.querySelector('.stage-header')?.getBoundingClientRect().bottom ?? 0;
    const bounds = element.getBoundingClientRect();
    if (bounds.top < Math.max(headerBottom, 0) || bounds.bottom > innerHeight) {
        element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
}

export function mountMakerStudios() {
    const workspace = document.getElementById('editor-workspace');
    const source = document.getElementById('workspace-source-controls');
    const settings = document.getElementById('workspace-model-controls');
    if (!workspace || !source || !settings) return {};
    const header = document.querySelector('.stage-header');
    if (header) {
        const updateHeaderHeight = () => {
            workspace.style.setProperty('--maker-header-height', `${header.getBoundingClientRect().height}px`);
        };
        updateHeaderHeight();
        new ResizeObserver(updateHeaderHeight).observe(header);
    }
    const sourcePlaceholder = document.createComment('Shared source position');
    const settingsPlaceholder = document.createComment('Shared settings position');
    const status = document.getElementById('status-text');
    const statusPlaceholder = document.createComment('Shared status position');
    source.before(sourcePlaceholder);
    settings.before(settingsPlaceholder);
    status?.before(statusPlaceholder);
    if (status) {
        const syncStatus = () => {
            status.toggleAttribute('data-maker-quiet', status.textContent.trim() === 'Preview generated!');
        };
        new MutationObserver(syncStatus).observe(status, { childList: true, characterData: true, subtree: true });
    }
    const fileInput = document.getElementById('file-input');
    const sourceImage = document.getElementById('source-image');
    const originalPanel = document.getElementById('original-image-panel');
    const originalPlaceholder = document.createComment('Shared original preview position');
    originalPanel?.before(originalPlaceholder);
    const mounted = new Map();
    let active = null;
    let sourceName = '';

    for (const [key, profile] of Object.entries(chapters)) {
        const root = document.querySelector(profile.root);
        if (!root || !root.querySelector(profile.preview)) continue;
        const studio = create('div', 'maker-studio', root);
        studio.dataset.studio = key;
        const rail = create('div', 'maker-studio-rail', studio);
        rail.setAttribute('role', 'group');
        rail.setAttribute('aria-label', `${profile.label} tools`);
        const stage = create('div', 'maker-studio-view', studio);
        const sourceBar = create('div', 'maker-studio-source', stage);
        sourceBar.dataset.makerSourceDrop = '';
        move(profile.sourcePreview, sourceBar);
        const sourceFile = create('span', 'maker-studio-filename', sourceBar);
        if (key === 'svg') sourceFile.textContent = 'Import an image to begin';
        const compare = create('button', 'btn-secondary maker-studio-compare', sourceBar);
        compare.type = 'button';
        compare.textContent = 'View original';
        compare.setAttribute('aria-pressed', 'false');
        const replace = create('button', 'btn-secondary maker-studio-replace', sourceBar);
        replace.type = 'button';
        replace.textContent = profile.changeLabel;
        replace.addEventListener('click', () => fileInput?.click());

        const preview = move(profile.preview, stage);
        const model = preview.querySelector('.model-preview-card');
        const comparison = create('div', 'maker-studio-comparison', model.querySelector('.obj-preview-stage'));
        comparison.id = `studio-${key}-comparison`;
        comparison.hidden = true;
        const compareImage = create('img', '', comparison);
        compareImage.alt = key === 'svg' ? 'Original source image' : 'Current source logo';
        const compareLabel = create('span', '', comparison);
        compareLabel.textContent = 'Original source';
        const comparisonSource = sourceBar.querySelector('img');
        compare.setAttribute('aria-controls', comparison.id);
        function showOriginal(show) {
            if (show && !comparisonSource?.getAttribute('src')) return;
            if (show) compareImage.src = comparisonSource.src;
            comparison.hidden = !show;
            compare.setAttribute('aria-pressed', String(show));
            const returnLabel = model.hasAttribute('data-flat-view') ? 'Return to preview' : 'Return to 3D';
            compare.textContent = show ? returnLabel : 'View original';
        }
        compare.addEventListener('click', () => showOriginal(comparison.hidden));
        comparisonSource?.addEventListener('load', () => {
            if (!comparison.hidden) showOriginal(true);
        });
        const cameraHeader = model?.querySelector('.output-card-header');
        const workTitle = model?.querySelector('.output-card-title');
        const cameraExtras = cameraHeader && create('details', 'maker-studio-camera-settings', cameraHeader);
        const cameraSummary = cameraExtras && create('summary', '', cameraExtras);
        if (cameraSummary) {
            cameraSummary.setAttribute('aria-label', 'View options');
            cameraSummary.title = 'View options';
            cameraSummary.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14m-14 5h14M5 17h14"/><rect x="8" y="5" width="3" height="4" rx="1" fill="currentColor" stroke="none"/><rect x="15" y="10" width="3" height="4" rx="1" fill="currentColor" stroke="none"/><rect x="9" y="15" width="3" height="4" rx="1" fill="currentColor" stroke="none"/></svg>';
        }
        const cameraPopover = cameraExtras && create('div', 'maker-studio-camera-popover', cameraExtras);
        const prefix = key === 'svg' ? 'obj-' : 'logo-obj-';
        const viewControls = cameraHeader?.querySelector('.preview-card-actions');
        for (const id of ['build-plate-toggle', 'recenter', 'target-lock']) move(`#${prefix}${id}`, cameraPopover);
        const bedPicker = viewControls?.querySelector('.preview-bed-picker');
        if (bedPicker && cameraPopover) cameraPopover.append(bedPicker);
        const fitGroup = cameraHeader && create('div', 'maker-studio-fit', cameraHeader);
        for (const id of ['fit-model-view', 'fit-view']) move(`#${prefix}${id}`, fitGroup);
        if (cameraHeader && cameraExtras) cameraHeader.append(cameraExtras);
        if (workTitle) workTitle.firstChild.textContent = '3D preview ';
        let output = preview.querySelector('.codex-foundry-actions');
        if (key === 'logo') {
            output = create('div', 'maker-studio-actions', stage);
            move('#logo-html-render-btn', output)?.classList.replace('btn-primary', 'btn-secondary');
            move('#logo-generate-preview-btn', output)?.classList.replace('btn-primary', 'btn-secondary');
            const download = document.getElementById('logo-export-3mf-btn');
            const oldCard = download?.closest('.footer-action-card');
            if (download) output.append(download);
            oldCard?.remove();
        } else {
            output?.classList.add('maker-studio-actions');
            if (output) stage.append(output);
        }
        const preflight = key === 'svg' ? preview.querySelector('.folio-print-check') : preview.querySelector('.model-preflight-head');
        const metrics = key === 'logo' ? move('#tab-logo .model-preflight', stage) : move('.folio-print-metrics', stage);
        metrics?.classList.add('maker-studio-metrics');
        if (output && metrics) {
            const facts = create('div', 'maker-studio-facts', output);
            if (preflight) facts.append(preflight);
            const size = metrics.querySelector('[id$="model-size-readout"]')?.parentElement;
            const filaments = metrics.querySelector('[id$="preflight-layers"]')?.parentElement;
            for (const fact of [size, filaments]) if (fact) facts.append(fact);
            const actions = create('div', 'maker-studio-commands', output);
            for (const button of Array.from(output.children).filter(child => child instanceof HTMLButtonElement)) {
                actions.append(button);
            }
        }
        const inspector = create('div', 'maker-studio-inspector', studio);
        const panes = new Map();
        let open = null;
        let initialSource = key === 'svg' && !sourceImage?.hasAttribute('src');

        function select(next, { focus = false } = {}) {
            const previous = panes.get(open);
            open = next;
            studio.toggleAttribute('data-inspecting', Boolean(next));
            inspector.hidden = !next;
            for (const [name, pane] of panes) {
                pane.panel.hidden = name !== next;
                pane.button.setAttribute('aria-expanded', String(name === next));
            }
            const destination = next ? panes.get(next)?.title : previous?.button;
            if (focus && destination) {
                destination.focus({ preventScroll: true });
                bringIntoView(destination);
            }
        }

        for (const [name, [heading, ...nodes]] of Object.entries(profile.pages)) {
            const id = `studio-${key}-${name}`;
            const button = create('button', 'maker-studio-tool', rail);
            button.type = 'button';
            button.setAttribute('aria-controls', id);
            const label = name[0].toUpperCase() + name.slice(1);
            button.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg><span>${label}</span>`;
            const panel = create('section', 'maker-studio-panel', inspector);
            panel.id = id;
            panel.setAttribute('aria-labelledby', `${id}-title`);
            const header = create('div', 'maker-studio-panel-heading', panel);
            const title = create('h2', '', header);
            title.id = `${id}-title`;
            title.tabIndex = -1;
            title.textContent = heading;
            const close = create('button', 'maker-studio-close', header);
            close.type = 'button';
            close.setAttribute('aria-label', `Close ${heading.toLowerCase()}`);
            close.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
            const body = create('div', 'maker-studio-panel-body', panel);
            for (const node of nodes) {
                if (node === '#logo-layers-toggle') {
                    const card = document.querySelector(node)?.parentElement;
                    if (card) body.append(card);
                } else {
                    move(node, body);
                }
            }
            if (key === 'logo' && name === 'type') {
                const useText = create('button', 'btn-secondary maker-studio-use-text', body);
                useText.type = 'button';
                useText.textContent = 'Switch to Text / HTML';
                useText.addEventListener('click', () => {
                    document.querySelector('#tab-logo [data-logo-source-mode="html"]')?.click();
                    bringIntoView(title);
                    title.focus({ preventScroll: true });
                });
                const presets = body.querySelector('#logo-preset-gallery');
                const heading = body.querySelector('.logo-builder-heading');
                if (heading && presets) {
                    const group = create('details', 'maker-studio-presets', body.querySelector('#logo-simple-builder'));
                    const label = create('summary', '', group);
                    label.textContent = 'Printable presets';
                    group.append(heading, presets);
                }
            }
            panes.set(name, { panel, title, button, body });
            button.addEventListener('click', () => {
                initialSource = false;
                select(open === name ? null : name, { focus: true });
            });
            close.addEventListener('click', () => select(null, { focus: true }));
        }
        // Remove empty layout wrappers only after their controls have moved.
        if (key === 'svg') root.querySelector('.slicer-workbench')?.remove();
        if (key === 'logo') root.querySelector('.folio-logo-source-workbench')?.remove();
        studio.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.defaultPrevented ||
                studio.querySelector('[data-obj-gestures][aria-pressed="true"]')) return;
            if (cameraExtras?.open && cameraExtras.contains(event.target)) {
                event.preventDefault();
                cameraExtras.open = false;
                cameraSummary.focus();
                return;
            }
            if (!comparison.hidden && (sourceBar.contains(event.target) || comparison.contains(event.target))) {
                event.preventDefault();
                showOriginal(false);
                return;
            }
            if (!open) return;
            if (!inspector.contains(event.target) && !rail.contains(event.target)) return;
            event.preventDefault();
            select(null, { focus: true });
        });

        if (key === 'svg') {
            // The old empty-state art fits the new viewport and disappears at import.
            const art = document.querySelector('.codex-foundry-plate');
            if (art) preview.querySelector('.obj-preview-stage')?.append(art);
            studio.toggleAttribute('data-source-ready', Boolean(sourceImage?.hasAttribute('src')));
            output?.querySelector('.codex-settings-link')?.remove();
        } else {
            move('.folio-logo-render-actions', sourceBar);
            const design = root.querySelector('#logo-first-design');
            comparisonSource?.addEventListener('load', () => {
                if (!design?.isConnected) return;
                design.src = comparisonSource.src;
                design.hidden = false;
            });
            root.querySelector('#logo-edit-name')?.addEventListener('click', () => {
                select('type', { focus: true });
                if (!root.querySelector('[data-logo-source-mode="html"].active')) {
                    root.querySelector('[data-logo-source-mode="html"]')?.click();
                }
                const field = root.querySelector('#logo-builder-text');
                field?.focus({ preventScroll: true });
                field?.select();
            });
        }

        const compact = matchMedia('(min-width: 1024px)').matches;
        select(key === 'svg' && !initialSource ? null : key === 'logo' && !compact ? null : profile.open);
        mounted.set(key, {
            studio, panes, sourceFile, sourceBar, replace, output,
            deactivate() {
                showOriginal(false);
                if (cameraExtras) cameraExtras.open = false;
            },
            sourceChanged() {
                studio.setAttribute('data-source-ready', '');
                if (!initialSource) return;
                initialSource = false;
                const focus = inspector.contains(document.activeElement);
                select(null, { focus });
            }
        });
    }

    function activate(name) {
        active?.deactivate();
        active = mounted.get(name) ?? null;
        workspace.toggleAttribute('data-maker-studio', Boolean(active));
        if (active) {
            active.panes.get('source')?.body.append(source);
            active.panes.get('print')?.body.append(settings);
            if (status) active.output?.after(status);
            if (name === 'svg' && originalPanel) active.sourceBar.prepend(originalPanel);
            else if (originalPanel) originalPlaceholder.after(originalPanel);
        } else {
            sourcePlaceholder.after(source);
            settingsPlaceholder.after(settings);
            if (status) statusPlaceholder.after(status);
            if (originalPanel) originalPlaceholder.after(originalPanel);
        }
        if (sourceImage?.hasAttribute('src')) {
            mounted.get('svg')?.sourceChanged();
            if (sourceName && active) active.sourceFile.textContent = sourceName;
            if (active) active.replace.textContent = 'Replace image';
        }
    }

    function imageLoaded(name) {
        sourceName = name;
        if (active) {
            active.sourceFile.textContent = sourceName;
            active.replace.textContent = 'Replace image';
            if (active === mounted.get('svg')) active.sourceChanged();
        }
    }

    return { activate, imageLoaded };
}
