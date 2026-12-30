const VERSION_MANIFEST_PATH = './app-version.json';
// Tool shells load this bootstrap behind the generated release key so a stale
// CDN 404 for an earlier deployment can never block the current application.
const TOOL_PATHS = new Set(['/3d-obj', '/logo', '/raster', '/annotate', '/bulk', '/pdf', '/svg']);

function rememberRequestedTool() {
    const route = window.location.pathname.replace(/\.html$/i, '');
    if (!TOOL_PATHS.has(route)) return;
    try {
        window.localStorage.setItem('genesis:lastTool', route);
    } catch {
        // Navigation remains usable when storage is blocked.
    }
}

function beginBootFeedback() {
    const overlay = document.getElementById('loader-overlay');
    const title = document.getElementById('loader-title');
    const subtitle = document.getElementById('loader-subtitle');
    if (title) title.textContent = 'Opening your tools…';
    if (subtitle) {
        subtitle.classList.add('hidden');
    }
    if (overlay) overlay.style.display = 'flex';

    const captureEarlyImport = (event) => {
        if (window.__GENESIS_APP_EVENTS_BOUND__) return;
        const input = event.target;
        if (input?.id === 'file-input' && input.files?.[0]) {
            window.__GENESIS_PENDING_IMPORT_FILE__ = input.files[0];
        }
    };
    document.addEventListener('change', captureEarlyImport, true);
    return () => document.removeEventListener('change', captureEarlyImport, true);
}

function showBootError(error) {
    console.error('Application boot failed:', error);
    const overlay = document.getElementById('loader-overlay');
    const title = document.getElementById('loader-title');
    const subtitle = document.getElementById('loader-subtitle');
    if (title) title.textContent = 'The app could not start';
    if (subtitle) {
        subtitle.textContent = 'Check your connection and try again.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Try again';
        retry.className = 'btn-primary';
        retry.addEventListener('click', () => window.location.reload());
        subtitle.after(retry);
        subtitle.classList.remove('hidden');
    }
    if (overlay) {
        overlay.dataset.state = 'error';
        overlay.style.display = 'flex';
    }
}

async function readCurrentVersion() {
    const manifestUrl = new URL(VERSION_MANIFEST_PATH, import.meta.url);
    manifestUrl.searchParams.set('request', `${Date.now()}`);
    const response = await fetch(manifestUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Version manifest returned HTTP ${response.status}.`);
    const manifest = await response.json();
    if (manifest?.schema !== 1 || !/^r-[a-f0-9]{16}$/.test(manifest?.version || '')) {
        throw new Error('Version manifest is invalid.');
    }
    return manifest.version;
}

async function boot() {
    const version = await readCurrentVersion();
    window.__GENESIS_APP_VERSION__ = version;
    window.__GENESIS_BOOTSTRAP_MANAGED__ = true;

    const style = document.getElementById('app-stylesheet');
    if (style) style.href = `style.css?v=${encodeURIComponent(version)}`;
    const stageStyle = document.getElementById('stage-stylesheet');
    if (stageStyle) stageStyle.href = `stage-theme.css?v=${encodeURIComponent(version)}`;
    const folioStyle = document.getElementById('folio-stylesheet');
    if (folioStyle) folioStyle.href = `folio.css?v=${encodeURIComponent(version)}`;

    const app = await import(`./converter.js?v=${encodeURIComponent(version)}`);
    await app.startApplication();
}

rememberRequestedTool();
const stopCapturingEarlyImport = beginBootFeedback();
try {
    await boot();
    window.__GENESIS_APP_READY__ = true;
    stopCapturingEarlyImport();
    const overlay = document.getElementById('loader-overlay');
    if (overlay) overlay.style.display = 'none';
} catch (error) {
    stopCapturingEarlyImport();
    showBootError(error);
}
