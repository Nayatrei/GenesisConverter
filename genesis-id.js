(function initializeGenesisId(global) {
    'use strict';

    const SESSION_KEY = 'genesis:id:session:v1';
    const PENDING_KEY = 'genesis:id:pending:v1';
    // Local disconnect asks the next connection to show the Genesis ID account
    // chooser. localStorage (not sessionStorage) so a new tab honors it too; the
    // value is a bare marker, never account data or a credential.
    const SELECT_ACCOUNT_KEY = 'genesis:id:select-account:v1';
    // One-shot, same-tab signals from the callback page to the page it returns
    // to. They never carry a token or any text taken from the callback URL.
    const NOTICE_KEY = 'genesis:id:notice:v1';
    const RETRY_KEY = 'genesis:id:retry:v1';
    const RETRY_SIGNAL_TTL_MS = 60 * 1000;
    // Names the IndexedDB entry (the pending state) whose files the returning
    // page should restore. The files themselves never enter Web Storage.
    const RESTORE_KEY = 'genesis:id:restore:v1';
    // Work preservation: the tool's original input files are kept in this
    // origin's IndexedDB only for the round trip to Genesis ID, keyed by the
    // pending state, and removed on restore, callback error, or expiry.
    const WORK_DB_NAME = 'genesis-id-work';
    const WORK_STORE = 'entries';
    const WORK_MAX_BYTES = 50 * 1024 * 1024;
    const WORK_RESTORE_WAIT_MS = 30 * 1000;
    const WORK_PROVIDER_ID = /^[a-z0-9-]{1,40}$/u;
    const RESTORE_FAILED = 'Files you added could not be restored. Please add them again.';
    const NOTICES = Object.freeze({
        cancelled: 'Sign-in was cancelled.',
        incomplete: 'Genesis ID sign-in did not complete.'
    });
    const INVALID_CALLBACK = 'Genesis ID callback is invalid or expired. Please start again.';
    const PENDING_TTL_MS = 10 * 60 * 1000;
    const TOKEN_REFRESH_SKEW_MS = 60 * 1000;
    const ACCOUNT_REFRESH_MS = 60 * 1000;
    // Network, timeout and 5xx failures keep the connection and retry at
    // 2s, 4s, 8s ... capped at the regular polling interval.
    const TRANSIENT_RETRY_BASE_MS = 2 * 1000;
    const TRANSIENT_NOTE = 'Couldn\'t refresh account details. Retrying\u2026';
    const EXPIRED_NOTE = 'Your connection expired. Please connect again.';
    const REQUEST_TIMEOUT_MS = 15 * 1000;
    // 64 random bytes -> 86 base64url characters (RFC 7636 allows 43-128).
    const PKCE_VERIFIER_BYTES = 64;
    const MAX_RETURN_PATH_LENGTH = 2048;
    const MICROCREDITS_PER_SPARK = 1_000_000;
    const sparkNumberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
    const slots = new Set();
    let sessionGeneration = 0;
    let accountFlight = null;
    let accountTimer = null;
    let resumeTimer = null;
    let transientFailures = 0;
    let widgetNotice = '';
    let retryRequested = false;
    const workProviders = new Map();
    let workRestore = null;

    // `auth: true` marks a definitive failure: the stored session can never
    // succeed again and must be removed. Everything else is treated as transient.
    class GenesisIdError extends Error {
        constructor(message, { auth = false, status = 0, code = '', returnTo = '/', canRetry = false } = {}) {
            super(message);
            this.name = 'GenesisIdError';
            this.auth = auth;
            this.status = status;
            this.code = code;
            // Callback failures only: where the error page sends the user back.
            this.returnTo = returnTo;
            this.canRetry = canRetry;
        }
    }

    function authFailure(message) {
        return new GenesisIdError(message, { auth: true });
    }

    function isAccountAuthStatus(status) {
        return status === 401 || status === 403;
    }

    // Firebase's documented securetoken errors that mean this refresh token can
    // never work again. Other codes (API key, grant type, payload, project
    // mismatch) are configuration or transient problems and keep the session.
    const DEFINITIVE_REFRESH_ERRORS = new Set([
        'TOKEN_EXPIRED',
        'USER_DISABLED',
        'USER_NOT_FOUND',
        'INVALID_REFRESH_TOKEN',
        'MISSING_REFRESH_TOKEN'
    ]);

    function isRefreshRejection(_status, code) {
        // Messages can carry detail after the code, e.g. "TOKEN_EXPIRED : ...".
        const normalized = String(code || '').trim().split(/[\s:]/u)[0].toUpperCase();
        return DEFINITIVE_REFRESH_ERRORS.has(normalized);
    }

    function readMeta(name, fallback = '') {
        return document.querySelector(`meta[name="${name}"]`)?.content?.trim() || fallback;
    }

    function getConfig() {
        const identityOrigin = new URL(
            readMeta('genesis-id-origin', 'https://id.genesisframeworks.com')
        ).origin;
        const appId = readMeta('genesis-id-app-id', 'genesis-editor');
        const callbackPath = readMeta('genesis-id-callback-path', '/auth/callback/');
        if (!/^[a-z0-9-]{2,40}$/.test(appId)) throw new Error('Genesis ID app configuration is invalid.');
        const callbackUrl = new URL(callbackPath, global.location.origin);
        if (callbackUrl.origin !== global.location.origin) {
            throw new Error('Genesis ID callback must stay on this application origin.');
        }
        return {
            appId,
            callbackUri: callbackUrl.toString(),
            identityOrigin
        };
    }

    function base64Url(bytes) {
        let binary = '';
        bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
        return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
    }

    function randomValue(byteLength) {
        const bytes = new Uint8Array(byteLength);
        global.crypto.getRandomValues(bytes);
        return base64Url(bytes);
    }

    async function pkceChallenge(verifier) {
        const digest = await global.crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(verifier)
        );
        return base64Url(new Uint8Array(digest));
    }

    const UNSAFE_PATH_CHARACTERS = /[\\\u0000-\u001F\u007F]/u;

    function decodedPath(pathname) {
        try {
            return decodeURIComponent(pathname);
        } catch {
            return null;
        }
    }

    // Accepts only a same-origin, root-relative path. The returned string is
    // handed to location.replace(), so it must never be protocol-relative
    // (`//host`, `/\\host`) once the browser normalizes it.
    function safeReturnTo(candidate) {
        const fallback = '/';
        if (typeof candidate !== 'string' || !candidate || candidate.length > MAX_RETURN_PATH_LENGTH) return fallback;
        if (candidate[0] !== '/' || candidate[1] === '/' || UNSAFE_PATH_CHARACTERS.test(candidate)) return fallback;
        let target;
        try {
            target = new URL(candidate, global.location.origin);
        } catch {
            return fallback;
        }
        if (target.origin !== global.location.origin || target.username || target.password) return fallback;
        const { pathname } = target;
        // Dot segments (`/.//x`, `/%2e//x`) collapse into `//x` during URL parsing.
        if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('\\')) return fallback;
        const decoded = decodedPath(pathname);
        if (
            decoded === null
            || decoded.startsWith('//')
            || UNSAFE_PATH_CHARACTERS.test(decoded)
            || decoded.toLowerCase().startsWith('/auth/callback')
        ) return fallback;
        const result = `${pathname}${target.search}${target.hash}`;
        if (result[0] !== '/' || result[1] === '/' || result[1] === '\\') return fallback;
        return result;
    }

    function readJsonStorage(key) {
        try {
            const value = global.sessionStorage.getItem(key);
            return value ? JSON.parse(value) : null;
        } catch {
            return null;
        }
    }

    function writeJsonStorage(key, value) {
        global.sessionStorage.setItem(key, JSON.stringify(value));
    }

    function writeSessionValue(key, value) {
        try {
            global.sessionStorage.setItem(key, value);
        } catch {
            // Signals are best effort; navigation still works without them.
        }
    }

    function takeSessionValue(key) {
        try {
            const value = global.sessionStorage.getItem(key);
            global.sessionStorage.removeItem(key);
            return value;
        } catch {
            return null;
        }
    }

    function isCallbackDocument() {
        try {
            const callbackPath = new URL(getConfig().callbackUri).pathname.replace(/\/+$/u, '');
            return global.location.pathname.replace(/\/+$/u, '') === callbackPath;
        } catch {
            return false;
        }
    }

    function clearSession() {
        sessionGeneration += 1;
        clearTimeout(accountTimer);
        clearTimeout(resumeTimer);
        accountFlight = null;
        transientFailures = 0;
        try {
            global.sessionStorage.removeItem(SESSION_KEY);
        } catch {
            // The converter remains available when browser storage is blocked.
        }
    }

    function sessionSnapshot() {
        let stored = null;
        try { stored = global.sessionStorage.getItem(SESSION_KEY); } catch { /* Optional connection. */ }
        return { generation: sessionGeneration, stored };
    }

    function isCurrentSession(snapshot) {
        const current = sessionSnapshot();
        return snapshot.generation === current.generation && snapshot.stored === current.stored;
    }

    function storeCurrentSession(snapshot, session) {
        if (!isCurrentSession(snapshot)) throw new Error('Genesis ID session changed.');
        writeJsonStorage(SESSION_KEY, session);
        snapshot.stored = global.sessionStorage.getItem(SESSION_KEY);
    }

    async function fetchWithTimeout(url, options) {
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, REQUEST_TIMEOUT_MS);
        try {
            const response = await fetch(url, { ...options, signal: controller.signal });
            // Consume within the timeout too; a stalled response body is not fresh account data.
            let body = null;
            let readable = true;
            try {
                body = await response.json();
            } catch {
                readable = false;
            }
            if (timedOut) throw new GenesisIdError('Genesis ID did not respond in time.', { code: 'timeout' });
            return {
                ok: response.ok,
                status: response.status,
                // Reproduces the read failure so readResponseJson can classify it.
                json: async () => {
                    if (!readable) throw new SyntaxError('Unreadable response body.');
                    return body;
                }
            };
        } catch (error) {
            if (error instanceof GenesisIdError) throw error;
            throw new GenesisIdError(
                timedOut ? 'Genesis ID did not respond in time.' : 'Genesis ID could not be reached.',
                { code: timedOut ? 'timeout' : 'network' }
            );
        } finally {
            clearTimeout(timer);
        }
    }

    async function readResponseJson(response, fallbackMessage, isAuthFailure = () => false) {
        let body = null;
        let readable = true;
        try {
            body = await response.json();
        } catch {
            readable = false;
        }
        const status = Number(response.status) || 0;
        if (!response.ok) {
            const code = typeof body?.error?.message === 'string' ? body.error.message : '';
            throw new GenesisIdError(fallbackMessage, { status, code, auth: isAuthFailure(status, code) });
        }
        // A success status whose body was cut off or is not a JSON object (for
        // example a proxy's HTML page) says nothing about the account: transient.
        if (!readable || !body || typeof body !== 'object' || Array.isArray(body)) {
            throw new GenesisIdError('Genesis ID returned an unreadable response.', { status, code: 'network' });
        }
        return body;
    }

    async function fetchPublicConfig() {
        const { identityOrigin } = getConfig();
        const response = await fetchWithTimeout(`${identityOrigin}/api/v1/account/config`, {
            cache: 'no-store',
            credentials: 'omit',
            headers: { Accept: 'application/json' }
        });
        const config = await readResponseJson(response, 'Genesis ID configuration is unavailable.');
        if (!config?.firebase?.apiKey) throw new Error('Genesis ID Firebase configuration is incomplete.');
        return config;
    }

    function tokenClaims(idToken) {
        try {
            const payload = idToken.split('.')[1];
            const normalized = payload.replaceAll('-', '+').replaceAll('_', '/');
            const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
            return JSON.parse(atob(padded));
        } catch {
            return null;
        }
    }

    function tokenExpiry(idToken, fallbackSeconds = 3600) {
        const expiresAt = Number(tokenClaims(idToken)?.exp) * 1000;
        if (Number.isFinite(expiresAt)) return expiresAt;
        return Date.now() + fallbackSeconds * 1000;
    }

    async function exchangeFirebaseCustomToken(firebaseCustomToken) {
        const publicConfig = await fetchPublicConfig();
        const response = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(publicConfig.firebase.apiKey)}`,
            {
                method: 'POST',
                cache: 'no-store',
                credentials: 'omit',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: firebaseCustomToken, returnSecureToken: true })
            }
        );
        const token = await readResponseJson(response, 'Genesis ID token exchange failed.');
        if (!token?.idToken) throw new Error('Genesis ID returned an incomplete token.');
        const claims = tokenClaims(token.idToken);
        const uid = claims?.sub;
        if (
            typeof uid !== 'string'
            || uid.length < 1
            || uid.length > 128
            || /[\u0000-\u001F\u007F]/u.test(uid)
            || (claims.user_id !== undefined && claims.user_id !== uid)
        ) {
            throw new Error('Genesis ID returned an incomplete token.');
        }
        return {
            schemaVersion: 1,
            uid,
            idToken: token.idToken,
            refreshToken: token.refreshToken || '',
            expiresAt: Date.now() + Math.max(60, Number(token.expiresIn) || 3600) * 1000
        };
    }

    async function refreshSession(session, snapshot) {
        if (!session?.refreshToken) throw authFailure('Genesis ID session expired.');
        const publicConfig = await fetchPublicConfig();
        if (!isCurrentSession(snapshot)) throw new Error('Genesis ID session changed.');
        const response = await fetchWithTimeout(
            `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(publicConfig.firebase.apiKey)}`,
            {
                method: 'POST',
                cache: 'no-store',
                credentials: 'omit',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'refresh_token',
                    refresh_token: session.refreshToken
                })
            }
        );
        const token = await readResponseJson(response, 'Genesis ID session refresh failed.', isRefreshRejection);
        if (
            !token?.id_token || token.user_id !== session.uid
            || tokenClaims(token.id_token)?.sub !== session.uid
            || (tokenClaims(token.id_token)?.user_id !== undefined && tokenClaims(token.id_token).user_id !== session.uid)
        ) throw authFailure('Genesis ID returned an incomplete session.');
        const nextSession = {
            schemaVersion: 1,
            uid: token.user_id,
            idToken: token.id_token,
            refreshToken: token.refresh_token || session.refreshToken,
            expiresAt: Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000
        };
        storeCurrentSession(snapshot, nextSession);
        return nextSession;
    }

    async function currentSession(snapshot) {
        const session = readJsonStorage(SESSION_KEY);
        if (
            !session
            || session.schemaVersion !== 1
            || typeof session.idToken !== 'string'
            || typeof session.uid !== 'string' || !session.uid
            || !Number.isFinite(session.expiresAt)
        ) return null;
        if (session.expiresAt > Date.now() + TOKEN_REFRESH_SKEW_MS) return session;
        return refreshSession(session, snapshot);
    }

    async function accountRequest(path, idToken) {
        const { identityOrigin } = getConfig();
        const response = await fetchWithTimeout(`${identityOrigin}${path}`, {
            cache: 'no-store',
            credentials: 'omit',
            headers: {
                Accept: 'application/json',
                Authorization: `Bearer ${idToken}`
            }
        });
        return readResponseJson(response, 'Genesis ID account could not be loaded.', isAccountAuthStatus);
    }

    async function loadAccount(idToken, uid) {
        const account = await accountRequest('/api/v1/account/me', idToken);
        if (
            account?.profile?.uid !== uid
            || (account?.access?.uid !== undefined && account.access.uid !== uid)
            || account?.access?.status !== 'active'
            || !['free', 'plus', 'pro'].includes(account?.access?.tier)
        ) throw authFailure('Genesis ID returned an unavailable account.');
        let credits = account?.credits;
        if (credits === undefined) {
            const creditResponse = await accountRequest('/api/v1/account/credits', idToken);
            credits = creditResponse?.credits;
        }
        return { ...account, credits: normalizeCredits(credits) };
    }

    function normalizeCredits(credits) {
        if (!credits || typeof credits !== 'object' || Array.isArray(credits)) {
            throw authFailure('Genesis ID returned an invalid Spark balance.');
        }
        const divisor = credits.microcreditsPerSpark;
        const available = credits.available;
        if (
            credits.unit !== 'microcredit'
            || divisor !== MICROCREDITS_PER_SPARK
            || typeof available !== 'number'
            || !Number.isFinite(available)
            || available < 0
        ) throw authFailure('Genesis ID returned an unsupported Spark balance.');
        return {
            amount: available / divisor,
            unlimited: credits.unlimited === true
        };
    }

    function creditLabel(balance) {
        if (balance.unlimited) return 'Unlimited Sparks';
        return `${sparkNumberFormat.format(balance.amount)} Sparks`;
    }

    function tierLabel(account) {
        const tier = String(account?.access?.tier || 'free');
        return tier.charAt(0).toUpperCase() + tier.slice(1);
    }

    function closeMenus(except) {
        slots.forEach((slot) => {
            if (slot === except) return;
            const menu = slot.querySelector('[data-genesis-id-menu]');
            const trigger = slot.querySelector('[data-genesis-id-trigger]');
            if (menu) menu.hidden = true;
            if (trigger) trigger.setAttribute('aria-expanded', 'false');
        });
    }

    function appendNotice(shell, text, neutral = true) {
        if (!text) return;
        const status = document.createElement('small');
        status.className = neutral ? 'genesis-id-message is-neutral' : 'genesis-id-message';
        status.setAttribute('role', 'status');
        status.textContent = text;
        shell.append(status);
    }

    function showWidgetNotice(text) {
        widgetNotice = text;
        slots.forEach((slot) => {
            const shell = slot.querySelector('.genesis-id-widget');
            if (!shell) return;
            shell.querySelector('.genesis-id-message.is-neutral')?.remove();
            appendNotice(shell, text);
        });
    }

    // Without an explicit message the widget shows the one-shot return notice
    // (for example a cancelled sign-in) in a neutral tone.
    function renderDisconnected(slot, message = '') {
        const neutral = !message && Boolean(widgetNotice);
        const text = message || widgetNotice;
        slot.replaceChildren();
        const shell = document.createElement('div');
        shell.className = 'genesis-id-widget is-disconnected';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'genesis-id-connect';
        button.textContent = 'Connect Genesis ID';
        button.addEventListener('click', () => {
            button.disabled = true;
            widgetNotice = '';
            void beginConnection().then((started) => {
                if (started !== false) return;
                // The user chose to stay with the files they added.
                button.disabled = false;
                button.focus({ preventScroll: true });
            }).catch((error) => {
                button.disabled = false;
                renderDisconnected(slot, error instanceof Error ? error.message : 'Could not start the Genesis ID connection.');
            });
        });
        shell.append(button);
        appendNotice(shell, text, neutral);
        slot.append(shell);
    }

    // `account` is null while details are unavailable; `note` then replaces any
    // tier, balance or paid-benefit copy so nothing stale is shown.
    function renderConnected(slot, account, note = '') {
        const wasOpen = slot.querySelector('[data-genesis-id-trigger]')?.getAttribute('aria-expanded') === 'true';
        const focusSelector = ['[data-genesis-id-trigger]', '[data-genesis-id-portal]', '[data-genesis-id-disconnect]']
            .find((selector) => slot.querySelector(selector) === document.activeElement);
        slot.replaceChildren();
        const shell = document.createElement('div');
        shell.className = 'genesis-id-widget is-connected';
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'genesis-id-account';
        trigger.dataset.genesisIdTrigger = '';
        trigger.setAttribute('aria-expanded', String(wasOpen));
        trigger.innerHTML = '<span class="genesis-id-dot" aria-hidden="true"></span><span>Genesis ID</span>';
        const accountText = account ? `${tierLabel(account)} · ${creditLabel(account.credits)}` : note;
        const summary = document.createElement('small');
        summary.dataset.genesisIdSummary = '';
        summary.textContent = accountText;
        trigger.append(summary);

        const menu = document.createElement('div');
        menu.className = 'genesis-id-menu';
        menu.dataset.genesisIdMenu = '';
        menu.hidden = !wasOpen;
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'Genesis ID account');
        const heading = document.createElement('strong');
        heading.textContent = account?.profile?.displayName || 'Genesis ID connected';
        const detail = document.createElement('span');
        detail.dataset.genesisIdDetail = '';
        detail.textContent = accountText;
        const benefit = document.createElement('small');
        benefit.dataset.genesisIdNote = '';
        const editorIncluded = account?.access?.status === 'active'
            && ['plus', 'pro'].includes(account?.access?.tier);
        if (!account) {
            benefit.textContent = note;
        } else {
            benefit.textContent = editorIncluded
                ? 'Editor is included with Plus / Pro. No extra app fee or Spark deduction.'
                : 'Free converters stay free without sign-in. Editor is also included with Plus / Pro at no extra app fee.';
        }
        const actions = document.createElement('div');
        actions.className = 'genesis-id-actions';
        const portal = document.createElement('a');
        portal.dataset.genesisIdPortal = '';
        portal.href = getConfig().identityOrigin;
        portal.target = '_blank';
        portal.rel = 'noopener noreferrer';
        portal.textContent = 'My account';
        const disconnect = document.createElement('button');
        disconnect.dataset.genesisIdDisconnect = '';
        disconnect.type = 'button';
        disconnect.textContent = 'Disconnect this device';
        disconnect.addEventListener('click', () => {
            requestAccountChooser();
            clearSession();
            slots.forEach((current) => renderDisconnected(current));
        });
        actions.append(portal, disconnect);
        menu.append(heading, detail, benefit, actions);
        trigger.addEventListener('click', () => {
            const opening = menu.hidden;
            closeMenus(opening ? slot : null);
            menu.hidden = !opening;
            trigger.setAttribute('aria-expanded', String(opening));
            if (opening) void refreshAccount();
        });
        shell.append(trigger, menu);
        appendNotice(shell, note ? '' : widgetNotice);
        slot.append(shell);
        // Decide at commit time, not request start: never steal focus back from another tool.
        if (focusSelector) slot.querySelector(focusSelector)?.focus({ preventScroll: true });
    }

    function renderRefreshing() {
        slots.forEach((slot) => {
            for (const selector of ['[data-genesis-id-summary]', '[data-genesis-id-detail]', '[data-genesis-id-note]']) {
                const element = slot.querySelector(selector);
                if (element) element.textContent = 'Checking account details…';
            }
        });
    }

    function scheduleAccountRefresh(session) {
        clearTimeout(accountTimer);
        // Access.recomputeAt describes the last recomputation, not a future grant expiry.
        // Revalidate boundedly instead of guessing an expiry from that timestamp.
        const delay = Math.max(1000, Math.min(ACCOUNT_REFRESH_MS, session.expiresAt - Date.now() - TOKEN_REFRESH_SKEW_MS));
        accountTimer = setTimeout(() => {
            renderRefreshing();
            if (!document.hidden) void refreshAccount();
        }, delay);
    }

    function scheduleTransientRetry() {
        clearTimeout(accountTimer);
        const exponent = Math.min(transientFailures - 1, 6);
        const delay = Math.min(ACCOUNT_REFRESH_MS, TRANSIENT_RETRY_BASE_MS * 2 ** exponent);
        // Hidden tabs wait for the focus/visibility resume path instead.
        accountTimer = setTimeout(() => {
            if (!document.hidden) void refreshAccount();
        }, delay);
    }

    function refreshAccount() {
        clearTimeout(resumeTimer);
        const snapshot = sessionSnapshot();
        if (accountFlight && isCurrentSession(accountFlight.snapshot)) return accountFlight.promise;
        clearTimeout(accountTimer);
        renderRefreshing();
        const flight = { snapshot, promise: null };
        flight.promise = (async () => {
            try {
                const session = await currentSession(snapshot);
                if (!isCurrentSession(snapshot)) return;
                if (!session) {
                    if (snapshot.stored) clearSession();
                    slots.forEach((slot) => renderDisconnected(slot));
                    return;
                }
                const account = await loadAccount(session.idToken, session.uid);
                if (!isCurrentSession(snapshot)) return;
                transientFailures = 0;
                slots.forEach((slot) => renderConnected(slot, account));
                scheduleAccountRefresh(session);
            } catch (error) {
                if (!isCurrentSession(snapshot)) return;
                if (error instanceof GenesisIdError && error.auth) {
                    clearSession();
                    slots.forEach((slot) => renderDisconnected(slot, EXPIRED_NOTE));
                    return;
                }
                // Offline, timeout or a 5xx is not a sign-out: keep the session.
                transientFailures += 1;
                slots.forEach((slot) => renderConnected(slot, null, TRANSIENT_NOTE));
                scheduleTransientRetry();
            } finally {
                if (accountFlight === flight) accountFlight = null;
            }
        })();
        accountFlight = flight;
        return flight.promise;
    }

    async function mountAll() {
        const found = [...document.querySelectorAll('[data-genesis-id-slot]')];
        slots.forEach((slot) => { if (!slot.isConnected) slots.delete(slot); });
        found.forEach((slot) => slots.add(slot));
        // Callback-only documents own an authentication transition, not an account widget.
        if (!slots.size) return;
        if (retryRequested) {
            retryRequested = false;
            if (!readJsonStorage(SESSION_KEY)) {
                slots.forEach((slot) => renderDisconnected(slot));
                slots.forEach((slot) => {
                    const button = slot.querySelector('.genesis-id-connect');
                    if (button) button.disabled = true;
                });
                try {
                    // Navigating before the load event can replace this history
                    // entry; wait so Back from the portal returns here.
                    await documentLoaded();
                    if (await beginConnection() === false) slots.forEach((slot) => renderDisconnected(slot));
                    return;
                } catch (error) {
                    slots.forEach((slot) => renderDisconnected(
                        slot,
                        error instanceof Error ? error.message : 'Could not start the Genesis ID connection.'
                    ));
                    return;
                }
            }
        }
        await refreshAccount();
    }

    function documentLoaded() {
        if (document.readyState === 'complete') return Promise.resolve();
        return new Promise((resolve) => global.addEventListener('load', () => resolve(), { once: true }));
    }

    // "Try again" on the callback error page: return to the original Editor page,
    // which then starts a fresh connection (new state and verifier) by itself.
    // The spent callback URL is replaced so Back never re-runs it.
    function retryConnection(returnTo = '/') {
        writeSessionValue(RETRY_KEY, String(Date.now()));
        global.location.replace(safeReturnTo(returnTo));
    }

    function consumeReturnSignals() {
        if (isCallbackDocument()) return;
        const notice = takeSessionValue(NOTICE_KEY);
        widgetNotice = Object.hasOwn(NOTICES, notice || '') ? NOTICES[notice] : '';
        const retryAt = Number(takeSessionValue(RETRY_KEY));
        retryRequested = Number.isFinite(retryAt)
            && retryAt <= Date.now() + 5000
            && Date.now() - retryAt <= RETRY_SIGNAL_TTL_MS;
        const restoreKey = takeSessionValue(RESTORE_KEY);
        if (restoreKey) void resumePreservedWork(restoreKey);
        else resumeWorkAfterHistoryReload();
    }

    // Back from the portal without the back/forward cache reloads the page, so
    // its files are gone; restore the copy saved for the abandoned attempt.
    function resumeWorkAfterHistoryReload() {
        let navigationType = '';
        try {
            navigationType = global.performance?.getEntriesByType?.('navigation')?.[0]?.type || '';
        } catch {
            return;
        }
        if (navigationType !== 'back_forward') return;
        const pending = readJsonStorage(PENDING_KEY);
        if (!pending?.preservedWork || typeof pending.state !== 'string') return;
        const here = safeReturnTo(`${global.location.pathname}${global.location.search}${global.location.hash}`);
        if (pending.returnTo !== here) return;
        try {
            writeJsonStorage(PENDING_KEY, { ...pending, preservedWork: false });
        } catch {
            return;
        }
        void resumePreservedWork(pending.state);
    }

    // ---- Work preservation -------------------------------------------------
    //
    // Connecting leaves the page, so a tool that holds user files registers a
    // provider:
    //   GenesisId.registerWorkProvider(id, {
    //       hasWork(): boolean,                       // synchronous
    //       snapshot(): Promise<{ files: File[], data?: cloneable } | null>,
    //       restore({ files, data }): Promise<void> | void
    //   })
    // snapshot() returns null when the work cannot be preserved. If every
    // provider with work can be preserved within WORK_MAX_BYTES, its files go to
    // IndexedDB for the round trip and are fed back through restore() on the
    // returning page. Otherwise the user confirms leaving first.

    function registerWorkProvider(id, provider) {
        if (
            typeof id !== 'string' || !WORK_PROVIDER_ID.test(id)
            || typeof provider?.hasWork !== 'function'
            || typeof provider?.snapshot !== 'function'
            || typeof provider?.restore !== 'function'
        ) throw new Error('Genesis ID work provider is invalid.');
        workProviders.set(id, provider);
        flushWorkRestore();
        return () => {
            if (workProviders.get(id) === provider) workProviders.delete(id);
        };
    }

    function providersWithWork() {
        return [...workProviders].filter(([, provider]) => {
            try {
                return provider.hasWork() === true;
            } catch {
                return true;
            }
        });
    }

    function isFreshWork(record) {
        return Number.isFinite(record?.createdAt)
            && record.createdAt <= Date.now() + 5000
            && Date.now() - record.createdAt <= PENDING_TTL_MS;
    }

    function openWorkDb() {
        return new Promise((resolve, reject) => {
            if (!global.indexedDB) {
                reject(new Error('IndexedDB is unavailable.'));
                return;
            }
            const request = global.indexedDB.open(WORK_DB_NAME, 1);
            request.onupgradeneeded = () => {
                if (!request.result.objectStoreNames.contains(WORK_STORE)) request.result.createObjectStore(WORK_STORE);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('IndexedDB could not be opened.'));
            request.onblocked = () => reject(new Error('IndexedDB is blocked.'));
        });
    }

    async function withWorkStore(mode, operate) {
        const db = await openWorkDb();
        try {
            return await new Promise((resolve, reject) => {
                const transaction = db.transaction(WORK_STORE, mode);
                let result;
                transaction.oncomplete = () => resolve(result);
                transaction.onerror = () => reject(transaction.error || new Error('Work storage failed.'));
                transaction.onabort = () => reject(transaction.error || new Error('Work storage was aborted.'));
                operate(transaction.objectStore(WORK_STORE), (value) => { result = value; });
            });
        } finally {
            db.close();
        }
    }

    async function workDbMayExist() {
        if (!global.indexedDB) return false;
        if (typeof global.indexedDB.databases !== 'function') return true;
        try {
            return (await global.indexedDB.databases()).some((database) => database.name === WORK_DB_NAME);
        } catch {
            return true;
        }
    }

    function putWork(key, record) {
        return withWorkStore('readwrite', (store) => { store.put(record, key); });
    }

    async function deleteWork(key) {
        if (typeof key !== 'string' || !key || !await workDbMayExist()) return;
        await withWorkStore('readwrite', (store) => { store.delete(key); });
    }

    // Reads and deletes in one transaction: the files then live only in memory.
    async function takeWork(key) {
        if (typeof key !== 'string' || !key || !await workDbMayExist()) return null;
        return withWorkStore('readwrite', (store, setResult) => {
            const request = store.get(key);
            request.onsuccess = () => {
                setResult(request.result ?? null);
                store.delete(key);
            };
        });
    }

    async function sweepExpiredWork() {
        if (!await workDbMayExist()) return;
        await withWorkStore('readwrite', (store) => {
            const request = store.openCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (!isFreshWork(cursor.value)) cursor.delete();
                cursor.continue();
            };
        });
    }

    async function snapshotWork(active) {
        const entries = [];
        let bytes = 0;
        for (const [id, provider] of active) {
            const snapshot = await provider.snapshot();
            const files = snapshot?.files;
            if (!Array.isArray(files) || !files.length || !files.every((file) => file instanceof Blob)) return null;
            bytes += files.reduce((sum, file) => sum + file.size, 0);
            if (bytes > WORK_MAX_BYTES) return null;
            entries.push({ id, files, data: snapshot.data ?? null });
        }
        return entries;
    }

    let activeConfirm = null;

    function confirmReload() {
        if (activeConfirm) return activeConfirm;
        activeConfirm = new Promise((resolve) => {
            const dialog = document.createElement('dialog');
            if (typeof dialog.showModal !== 'function') {
                resolve(global.confirm('Connecting Genesis ID reloads this page. Files you added will need to be added again.'));
                return;
            }
            dialog.className = 'genesis-id-confirm';
            dialog.dataset.genesisIdConfirm = '';
            dialog.setAttribute('aria-labelledby', 'genesis-id-confirm-title');
            dialog.setAttribute('aria-describedby', 'genesis-id-confirm-detail');
            const title = document.createElement('h2');
            title.id = 'genesis-id-confirm-title';
            title.textContent = 'Connecting Genesis ID reloads this page.';
            const detail = document.createElement('p');
            detail.id = 'genesis-id-confirm-detail';
            detail.textContent = 'Files you added will need to be added again.';
            const actions = document.createElement('div');
            actions.className = 'genesis-id-confirm-actions';
            const stay = document.createElement('button');
            stay.type = 'button';
            stay.dataset.genesisIdConfirmStay = '';
            stay.textContent = 'Stay';
            const proceed = document.createElement('button');
            proceed.type = 'button';
            proceed.dataset.genesisIdConfirmContinue = '';
            proceed.textContent = 'Continue';
            actions.append(stay, proceed);
            dialog.append(title, detail, actions);
            const finish = (result) => {
                if (dialog.open) dialog.close();
                dialog.remove();
                resolve(result);
            };
            stay.addEventListener('click', () => finish(false));
            proceed.addEventListener('click', () => finish(true));
            // Escape keeps the user's work.
            dialog.addEventListener('cancel', (event) => {
                event.preventDefault();
                finish(false);
            });
            document.body.append(dialog);
            dialog.showModal();
            stay.focus();
        }).finally(() => { activeConfirm = null; });
        return activeConfirm;
    }

    // Returns whether to continue and whether files were preserved under `key`.
    async function preserveWork(key) {
        const active = providersWithWork();
        if (!active.length) return { proceed: true, preserved: false };
        let entries = null;
        try {
            entries = await snapshotWork(active);
        } catch {
            entries = null;
        }
        if (entries) {
            try {
                await putWork(key, { schemaVersion: 1, createdAt: Date.now(), entries });
                return { proceed: true, preserved: true };
            } catch {
                await deleteWork(key).catch(() => {});
            }
        }
        return { proceed: await confirmReload(), preserved: false };
    }

    async function discardPendingWork() {
        const pending = readJsonStorage(PENDING_KEY);
        if (!pending?.preservedWork || typeof pending.state !== 'string') return;
        await deleteWork(pending.state).catch(() => {});
        try {
            writeJsonStorage(PENDING_KEY, { ...pending, preservedWork: false });
        } catch {
            // The pending transaction stays valid; only its work entry is gone.
        }
    }

    async function resumePreservedWork(key) {
        let record = null;
        try {
            record = await takeWork(key);
        } catch {
            record = null;
        }
        if (!record) return;
        if (!isFreshWork(record) || !Array.isArray(record.entries)) {
            showWidgetNotice(RESTORE_FAILED);
            return;
        }
        workRestore = {
            entries: record.entries.filter((entry) => typeof entry?.id === 'string' && Array.isArray(entry.files)),
            timer: setTimeout(() => {
                // No tool on this page claimed the files; drop them from memory.
                if (workRestore?.entries.length) showWidgetNotice(RESTORE_FAILED);
                workRestore = null;
            }, WORK_RESTORE_WAIT_MS)
        };
        flushWorkRestore();
    }

    function flushWorkRestore() {
        if (!workRestore) return;
        const remaining = [];
        for (const entry of workRestore.entries) {
            const provider = workProviders.get(entry.id);
            if (!provider) {
                remaining.push(entry);
                continue;
            }
            // Restore after the registering call stack, through the tool's own input path.
            setTimeout(() => {
                Promise.resolve()
                    .then(() => provider.restore({ files: entry.files, data: entry.data }))
                    .catch(() => showWidgetNotice(RESTORE_FAILED));
            }, 0);
        }
        workRestore.entries = remaining;
        if (!remaining.length) {
            clearTimeout(workRestore.timer);
            workRestore = null;
        }
    }

    function requestAccountChooser() {
        try {
            global.localStorage.setItem(SELECT_ACCOUNT_KEY, '1');
        } catch {
            // The chooser is a convenience; disconnect still succeeds without storage.
        }
    }

    function consumeAccountChooser() {
        try {
            const requested = global.localStorage.getItem(SELECT_ACCOUNT_KEY) === '1';
            global.localStorage.removeItem(SELECT_ACCOUNT_KEY);
            return requested;
        } catch {
            return false;
        }
    }

    async function beginConnection(returnTo = `${global.location.pathname}${global.location.search}${global.location.hash}`) {
        const config = getConfig();
        const state = randomValue(32);
        const verifier = randomValue(PKCE_VERIFIER_BYTES);
        const challenge = await pkceChallenge(verifier);
        // A previous, abandoned attempt must not leave its files behind.
        await discardPendingWork();
        const work = await preserveWork(state);
        if (!work.proceed) return false;
        try {
            writeJsonStorage(PENDING_KEY, {
                schemaVersion: 1,
                appId: config.appId,
                callbackUri: config.callbackUri,
                state,
                verifier,
                returnTo: safeReturnTo(returnTo),
                preservedWork: work.preserved,
                createdAt: Date.now()
            });
        } catch (error) {
            if (work.preserved) await deleteWork(state).catch(() => {});
            throw error;
        }
        const authorize = new URL('/login', config.identityOrigin);
        authorize.searchParams.set('app_id', config.appId);
        authorize.searchParams.set('redirect_uri', config.callbackUri);
        authorize.searchParams.set('state', state);
        authorize.searchParams.set('code_challenge', challenge);
        authorize.searchParams.set('code_challenge_method', 'S256');
        // Older portals ignore unknown parameters, so this is safe in any deploy order.
        if (consumeAccountChooser()) authorize.searchParams.set('prompt', 'select_account');
        global.location.assign(authorize.toString());
        return true;
    }

    function sameText(left, right) {
        if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
        let difference = 0;
        for (let index = 0; index < left.length; index += 1) {
            difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
        }
        return difference === 0;
    }

    function pendingForThisApp(pending, config) {
        return Boolean(pending)
            && pending.schemaVersion === 1
            && pending.appId === config.appId
            && pending.callbackUri === config.callbackUri
            && typeof pending.state === 'string'
            && pending.state.length > 0;
    }

    function isPendingFresh(pending) {
        return Number.isFinite(pending.createdAt)
            && pending.createdAt <= Date.now() + 5000
            && Date.now() - pending.createdAt <= PENDING_TTL_MS;
    }

    function callbackFailureMessage(error) {
        // Our own validation and gateway errors carry fixed copy. Browser fetch
        // failures (TypeError) get a generic message instead of engine text.
        if (error instanceof Error && !(error instanceof TypeError) && error.message) return error.message;
        return 'Genesis ID could not be reached. Please try again.';
    }

    async function completeCallback() {
        const snapshot = sessionSnapshot();
        const config = getConfig();
        const query = new URLSearchParams(global.location.search);
        const code = query.get('code') || '';
        const state = query.get('state') || '';
        // Only the presence of `error` and the fixed value access_denied are used.
        // `error`, `error_description` and any other URL text are never rendered.
        const providerError = query.get('error');
        const stored = readJsonStorage(PENDING_KEY);
        try {
            global.sessionStorage.removeItem(PENDING_KEY);
        } catch {
            // Validation below will fail safely if storage is unavailable.
        }
        const pending = pendingForThisApp(stored, config) ? stored : null;
        // Keep the original page before the transaction is gone, so even a failed
        // callback can send the user back to where they started.
        const returnTo = pending ? safeReturnTo(pending.returnTo) : '/';
        const stateMatches = Boolean(pending) && sameText(pending.state, state);
        const hasWork = Boolean(pending?.preservedWork);
        // A failed callback never keeps preserved files: delete them before failing.
        const failure = async (message) => {
            if (hasWork) await deleteWork(pending.state).catch(() => {});
            return new GenesisIdError(message, { returnTo, canRetry: Boolean(pending) });
        };
        const restoreWorkOnReturn = () => {
            if (hasWork) writeSessionValue(RESTORE_KEY, pending.state);
        };

        if (providerError !== null) {
            if (!stateMatches) throw await failure(INVALID_CALLBACK);
            writeSessionValue(NOTICE_KEY, providerError === 'access_denied' ? 'cancelled' : 'incomplete');
            // Cancelling sign-in should not cost the user their files.
            if (isPendingFresh(pending)) restoreWorkOnReturn();
            else if (hasWork) await deleteWork(pending.state).catch(() => {});
            return returnTo;
        }
        if (
            !stateMatches
            || typeof pending.verifier !== 'string'
            || pending.verifier.length < 43
            || pending.verifier.length > 128
            || !isPendingFresh(pending)
            || !/^[A-Za-z0-9_-]{40,100}$/.test(code)
        ) throw await failure(INVALID_CALLBACK);

        try {
            const response = await fetch(`${config.identityOrigin}/api/v1/auth/sso/exchange`, {
                method: 'POST',
                cache: 'no-store',
                credentials: 'omit',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    appId: config.appId,
                    redirectUri: config.callbackUri,
                    code,
                    codeVerifier: pending.verifier,
                    state
                })
            });
            const grant = await readResponseJson(response, 'Genesis ID sign-in code is invalid or expired.');
            if (grant?.appId !== config.appId || !grant?.firebaseCustomToken) {
                throw new Error('Genesis ID returned an invalid application token.');
            }
            const session = await exchangeFirebaseCustomToken(grant.firebaseCustomToken);
            storeCurrentSession(snapshot, session);
        } catch (error) {
            throw await failure(callbackFailureMessage(error));
        }
        restoreWorkOnReturn();
        return returnTo;
    }

    async function useManagedIdToken(idToken) {
        if (typeof idToken !== 'string' || idToken.length < 80 || idToken.split('.').length !== 3) {
            throw new Error('Managed Genesis ID token is invalid.');
        }
        const claims = tokenClaims(idToken);
        if (claims?.genesisApp !== getConfig().appId || claims?.genesisAgent !== true) {
            throw new Error('Managed Genesis ID token is not bound to this Agent application.');
        }
        const expiresAt = tokenExpiry(idToken, 0);
        if (expiresAt <= Date.now() + TOKEN_REFRESH_SKEW_MS) throw new Error('Managed Genesis ID token is expired.');
        clearSession();
        renderRefreshing();
        const snapshot = sessionSnapshot();
        const account = await loadAccount(idToken, claims.sub);
        storeCurrentSession(snapshot, {
            schemaVersion: 1,
            uid: account?.profile?.uid || '',
            idToken,
            refreshToken: '',
            expiresAt
        });
        await mountAll();
        return account;
    }

    document.addEventListener('click', (event) => {
        if (![...slots].some((slot) => slot.contains(event.target))) closeMenus();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeMenus();
    });
    function refreshOnResume() {
        clearTimeout(resumeTimer);
        const canResume = () => !document.hidden
            && [...slots].some((slot) => slot.isConnected)
            && readJsonStorage(SESSION_KEY);
        if (!canResume()) return;
        if (accountFlight && isCurrentSession(accountFlight.snapshot)) return;
        // Browsers commonly emit focus and visibilitychange together.
        resumeTimer = setTimeout(() => {
            if (canResume()) void refreshAccount();
        }, 100);
    }
    global.addEventListener('focus', refreshOnResume);
    document.addEventListener('visibilitychange', refreshOnResume);
    // Back from the ID portal can restore this document from the back/forward
    // cache with the Connect button still disabled from the click that left it.
    // Re-render immediately, then re-read the stored session. A stale pending
    // transaction may remain; the next Connect overwrites it.
    global.addEventListener('pageshow', (event) => {
        if (!event.persisted) return;
        // The files are still in this restored page; do not keep a stored copy.
        void discardPendingWork();
        slots.forEach((slot) => {
            if (slot.isConnected && slot.querySelector('.genesis-id-connect')) renderDisconnected(slot);
        });
        void mountAll();
    });

    global.GenesisId = Object.freeze({
        appId: 'genesis-editor',
        beginConnection,
        completeCallback,
        disconnect() {
            requestAccountChooser();
            clearSession();
            return mountAll();
        },
        mountAll,
        registerWorkProvider,
        retryConnection,
        safeReturnTo,
        useManagedIdToken
    });

    consumeReturnSignals();
    // Any load removes preserved files older than the pending lifetime.
    void sweepExpiredWork().catch(() => {});
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { void mountAll(); }, { once: true });
    } else {
        void mountAll();
    }
})(window);
