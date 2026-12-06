// The footer is static HTML; only the calendar year needs client-side sync.
document.querySelectorAll('[data-footer-year]').forEach((node) => {
    node.textContent = String(new Date().getFullYear());
});

const stageHeader = document.querySelector('.stage-header');
const toolsToggle = stageHeader?.querySelector('[data-stage-tools-toggle]');
const toolsNav = stageHeader?.querySelector('#stage-tools-navigation');
const currentTool = toolsToggle?.querySelector('[data-stage-tools-current]');
if (toolsToggle && toolsNav && currentTool) {
    // In CSS the whole nav remains visible until the disclosure is enhanced.
    const compactHeader = matchMedia('(max-width: 1023px)');
    const updateCurrentTool = () => {
        const active = toolsNav.querySelector('[aria-current="page"]');
        const path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        const matchingRoute = [...toolsNav.querySelectorAll('a')].find(link => link.getAttribute('href') === path);
        currentTool.textContent = (active || matchingRoute)?.textContent.trim() || 'Home';
    };
    const close = ({ returnFocus = false } = {}) => {
        if (toolsToggle.getAttribute('aria-expanded') !== 'true') return;
        if (returnFocus && compactHeader.matches) toolsToggle.focus({ preventScroll: true });
        toolsToggle.setAttribute('aria-expanded', 'false');
    };
    toolsToggle.addEventListener('click', () => {
        const expanded = toolsToggle.getAttribute('aria-expanded') === 'true';
        toolsToggle.setAttribute('aria-expanded', String(!expanded));
    });
    stageHeader.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && compactHeader.matches && toolsToggle.getAttribute('aria-expanded') === 'true') {
            event.preventDefault();
            close({ returnFocus: true });
        }
    });
    stageHeader.addEventListener('focusout', (event) => {
        if (event.relatedTarget && !stageHeader.contains(event.relatedTarget)) close();
    });
    document.addEventListener('click', (event) => {
        if (!stageHeader.contains(event.target)) close();
    });
    toolsNav.addEventListener('click', (event) => {
        if (!event.target.closest('a') || !compactHeader.matches) return;
        close({ returnFocus: toolsNav.contains(document.activeElement) });
    });
    compactHeader.addEventListener('change', () => close({ returnFocus: toolsNav.contains(document.activeElement) }));
    new MutationObserver(updateCurrentTool).observe(toolsNav, {
        subtree: true, attributes: true, attributeFilter: ['aria-current'],
    });
    updateCurrentTool();
    stageHeader.dataset.toolsEnhanced = '';
}
