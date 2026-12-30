(() => {
    const supportedTools = new Set(['/3d-obj', '/logo', '/raster', '/annotate', '/bulk', '/pdf']);
    const recentToolLink = document.querySelector('#recent-tool-link');

    if (recentToolLink) {
        try {
            const lastTool = window.localStorage.getItem('genesis:lastTool');
            if (supportedTools.has(lastTool)) {
                const name = document.querySelector(`[data-tool-path="${lastTool}"] strong`)?.textContent;
                recentToolLink.href = lastTool;
                recentToolLink.textContent = `Open ${name} again`;
                recentToolLink.parentElement.hidden = false;
            }
        } catch {
            // Do not suggest a recent tool when storage is blocked.
        }
    }

    document.querySelectorAll('[data-tool-path]').forEach((link) => {
        link.addEventListener('click', () => {
            try {
                window.localStorage.setItem('genesis:lastTool', link.dataset.toolPath);
            } catch {
                // Navigation should never depend on browser storage.
            }
        });
    });
})();
