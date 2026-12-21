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
    // Names the encrypted IndexedDB entry the returning page should restore and
    // carries its key ({ id, key }). The files themselves never enter Web Storage.
    const RESTORE_KEY = 'genesis:id:restore:v1';
    // Work preservation: the tool's original input files are encrypted with a
    // per-attempt AES-GCM key and kept in this origin's IndexedDB only for the
    // round trip to Genesis ID. The key lives only in this tab's sessionStorage
    // (the pending transaction, then the one-shot restore signal), so an entry
    // left behind is unreadable ciphertext; the next Editor visit removes any
    // entry older than the pending lifetime.
    const WORK_DB_NAME = 'genesis-id-work';
    const WORK_STORE = 'entries';
    const WORK_SCHEMA_VERSION = 2;
    // Set once this browser has stored work, so browsers without
    // indexedDB.databases() never create the database just to sweep it.
    const WORK_MARKER_KEY = 'genesis:id:work-used:v1';
    const WORK_REF_ID = /^[A-Za-z0-9_-]{32}$/u;
    const WORK_REF_KEY = /^[A-Za-z0-9_-]{43}$/u;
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
    // Retrying is bounded: a 4xx that is not a documented credential error
    // (bad API key, project mismatch, a misconfigured proxy) repeats forever, so
    // three in a row end the connection. Network/5xx failures end it only when
    // they have lasted 30 minutes (and at least five attempts) with an expired
    // ID token, which can no longer be used anyway.
    const CLIENT_ERROR_LIMIT = 3;
    const STALE_FAILURE_LIMIT_MS = 30 * 60 * 1000;
    const STALE_FAILURE_MIN_ATTEMPTS = 5;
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
    let clientErrorFailures = 0;
    let failingSince = 0;
    let widgetNotice = '';
    let widgetNoticeClearQueued = false;
    // A notice shown into live widgets survives re-renders for this long (the
    // refresh that follows a back/forward-cache restore), then clears.
    const WIDGET_NOTICE_HOLD_MS = 2000;
    let widgetNoticeHoldUntil = 0;
    let retryRequested = false;
    const workProviders = new Map();
    let workRestore = null;
    // Files of a failed callback that "Try again" carries into the new attempt.
    let carriedWork = null;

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
        clientErrorFailures = 0;
        failingSince = 0;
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

    // One-shot notices appear in the next render pass (every slot), then clear,
    // so later re-renders and account refreshes do not bring them back.
    function takeWidgetNotice() {
        const text = widgetNotice;
        if (text && widgetNoticeHoldUntil) {
            if (Date.now() < widgetNoticeHoldUntil) return text;
            widgetNotice = '';
            widgetNoticeHoldUntil = 0;
            return '';
        }
        if (text && !widgetNoticeClearQueued) {
            widgetNoticeClearQueued = true;
            queueMicrotask(() => {
                widgetNotice = '';
                widgetNoticeClearQueued = false;
            });
        }
        return text;
    }

    function showWidgetNotice(text) {
        let shown = false;
        slots.forEach((slot) => {
            const shell = slot.querySelector('.genesis-id-widget');
            if (!shell) return;
            shell.querySelector('.genesis-id-message.is-neutral')?.remove();
            appendNotice(shell, text);
            shown = true;
        });
        // Not rendered yet: the first render pass shows it, then it clears.
        widgetNotice = text;
        widgetNoticeHoldUntil = shown ? Date.now() + WIDGET_NOTICE_HOLD_MS : 0;
    }

    // Without an explicit message the widget shows the one-shot return notice
    // (for example a cancelled sign-in) in a neutral tone.
    function renderDisconnected(slot, message = '') {
        const notice = message ? '' : takeWidgetNotice();
        const neutral = !message && Boolean(notice);
        const text = message || notice;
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
            widgetNoticeHoldUntil = 0;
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
        appendNotice(shell, note ? '' : takeWidgetNotice());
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
                clientErrorFailures = 0;
                failingSince = 0;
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
                if (transientFailures === 1) failingSince = Date.now();
                const status = error instanceof GenesisIdError ? error.status : 0;
                clientErrorFailures = status >= 400 && status < 500 && status !== 408 && status !== 429
                    ? clientErrorFailures + 1
                    : 0;
                const expiresAt = Number(readJsonStorage(SESSION_KEY)?.expiresAt) || 0;
                const stale = transientFailures >= STALE_FAILURE_MIN_ATTEMPTS
                    && Date.now() - failingSince >= STALE_FAILURE_LIMIT_MS
                    && expiresAt <= Date.now();
                if (clientErrorFailures >= CLIENT_ERROR_LIMIT || stale) {
                    clearSession();
                    slots.forEach((slot) => renderDisconnected(slot, EXPIRED_NOTE));
                    return;
                }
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
        if (!slots.size) {
            releaseCarriedWork();
            return;
        }
        if (retryRequested) {
            retryRequested = false;
            if (readJsonStorage(SESSION_KEY)) {
                releaseCarriedWork();
            } else {
                slots.forEach((slot) => renderDisconnected(slot));
                slots.forEach((slot) => {
                    const button = slot.querySelector('.genesis-id-connect');
                    if (button) button.disabled = true;
                });
                try {
                    // Navigating before the load event can replace this history
                    // entry; wait so Back from the portal returns here.
                    await documentLoaded();
                    if (await beginConnection() === false) {
                        releaseCarriedWork();
                        slots.forEach((slot) => renderDisconnected(slot));
                    }
                    return;
                } catch (error) {
                    releaseCarriedWork();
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

    function currentPath() {
        return safeReturnTo(`${global.location.pathname}${global.location.search}${global.location.hash}`);
    }

    // Returns the restore promise (if any) so the expiry sweep runs after it.
    function consumeReturnSignals() {
        if (isCallbackDocument()) return null;
        const notice = takeSessionValue(NOTICE_KEY);
        widgetNotice = Object.hasOwn(NOTICES, notice || '') ? NOTICES[notice] : '';
        const retryAt = Number(takeSessionValue(RETRY_KEY));
        retryRequested = Number.isFinite(retryAt)
            && retryAt <= Date.now() + 5000
            && Date.now() - retryAt <= RETRY_SIGNAL_TTL_MS;
        const signal = takeRestoreSignal();
        if (signal && signal.returnTo !== currentPath()) {
            // For example a reloaded error page whose link fell back to "/":
            // this page cannot take those files, so do not decrypt them here.
            void deleteWork(signal.ref.id).catch(() => {});
            return resumeWorkAfterHistoryReload();
        }
        if (signal && retryRequested) {
            // "Try again" reuses the same encrypted entry for the new attempt.
            carriedWork = signal.ref;
            return null;
        }
        if (signal) return resumePreservedWork(signal.ref);
        return resumeWorkAfterHistoryReload();
    }

    function releaseCarriedWork() {
        const ref = carriedWork;
        carriedWork = null;
        if (ref) void resumePreservedWork(ref);
    }

    // Back from the portal without the back/forward cache reloads the page, so
    // its files are gone; restore the copy saved for the abandoned attempt.
    function resumeWorkAfterHistoryReload() {
        let navigationType = '';
        try {
            navigationType = global.performance?.getEntriesByType?.('navigation')?.[0]?.type || '';
        } catch {
            return null;
        }
        if (navigationType !== 'back_forward') return null;
        const pending = readJsonStorage(PENDING_KEY);
        const work = pendingWork(pending);
        if (!work || pending.returnTo !== currentPath()) return null;
        try {
            writeJsonStorage(PENDING_KEY, { ...pending, work: null });
        } catch {
            return null;
        }
        return resumePreservedWork(work);
    }

    // ---- Work preservation -------------------------------------------------
    //
    // Connecting leaves the page, so a tool that holds user files registers a
    // provider:
    //   GenesisId.registerWorkProvider(id, {
    //       hasWork(): boolean,                       // synchronous
    //       hasUnsavedChanges?(): boolean,            // optional, synchronous
    //       snapshot(): Promise<{ files: File[], data?: JSON-safe } | null>,
    //       restore({ files, data }): Promise<void> | void
    //   })
    // snapshot() returns null when the work cannot be preserved. If WebCrypto is
    // available and every provider with work fits within WORK_MAX_BYTES, its
    // files are encrypted into IndexedDB for the round trip and fed back
    // through restore() on the returning page. Otherwise, or when a provider
    // reports unsaved changes that only live in memory, the user confirms
    // leaving first.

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

    // Optional provider hook: state that is not part of the preserved files
    // (markup, crops, page choices). Its loss needs the user's confirmation.
    function hasUnsavedChanges([, provider]) {
        if (typeof provider.hasUnsavedChanges !== 'function') return false;
        try {
            return provider.hasUnsavedChanges() === true;
        } catch {
            return true;
        }
    }

    function isFreshWork(record) {
        return Number.isFinite(record?.createdAt)
            && record.createdAt <= Date.now() + 5000
            && Date.now() - record.createdAt <= PENDING_TTL_MS;
    }

    function parseWorkRef(value) {
        let ref = value;
        if (typeof value === 'string') {
            try {
                ref = JSON.parse(value);
            } catch {
                return null;
            }
        }
        return typeof ref?.id === 'string' && WORK_REF_ID.test(ref.id)
            && typeof ref?.key === 'string' && WORK_REF_KEY.test(ref.key)
            ? { id: ref.id, key: ref.key }
            : null;
    }

    function pendingWork(pending) {
        return parseWorkRef(pending?.work);
    }

    // The signal names the page it belongs to; any other page drops it.
    function writeRestoreSignal(ref, returnTo) {
        writeSessionValue(RESTORE_KEY, JSON.stringify({ id: ref.id, key: ref.key, returnTo }));
    }

    function takeRestoreSignal() {
        const value = takeSessionValue(RESTORE_KEY);
        const ref = parseWorkRef(value);
        if (!ref) return null;
        let returnTo = '/';
        try {
            returnTo = safeReturnTo(JSON.parse(value).returnTo);
        } catch {
            returnTo = '/';
        }
        return { ref, returnTo };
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

    function markWorkStorageUsed() {
        try {
            global.localStorage.setItem(WORK_MARKER_KEY, '1');
            return true;
        } catch {
            return false;
        }
    }

    // Only the sweep asks: every other operation names an entry this tab stored.
    function workStorageUsed() {
        if (!global.indexedDB) return false;
        try {
            return global.localStorage.getItem(WORK_MARKER_KEY) === '1';
        } catch {
            return false;
        }
    }

    function putWork(id, record) {
        return withWorkStore('readwrite', (store) => { store.put(record, id); });
    }

    async function deleteWork(id) {
        if (typeof id !== 'string' || !id || !global.indexedDB) return;
        await withWorkStore('readwrite', (store) => { store.delete(id); });
    }

    // Reads and deletes in one transaction: the files then live only in memory.
    async function takeWork(id) {
        if (typeof id !== 'string' || !id || !global.indexedDB) return null;
        return withWorkStore('readwrite', (store, setResult) => {
            const request = store.get(id);
            request.onsuccess = () => {
                setResult(request.result ?? null);
                store.delete(id);
            };
        });
    }

    // Restarts an entry's lifetime; false if it is gone (or, with requireFresh,
    // already expired, in which case it is removed).
    async function touchWork(id, { requireFresh = true } = {}) {
        return withWorkStore('readwrite', (store, setResult) => {
            const request = store.get(id);
            request.onsuccess = () => {
                const record = request.result;
                if (!record || record.schemaVersion !== WORK_SCHEMA_VERSION || (requireFresh && !isFreshWork(record))) {
                    if (record) store.delete(id);
                    setResult(false);
                    return;
                }
                store.put({ ...record, createdAt: Date.now() }, id);
                setResult(true);
            };
        });
    }

    async function sweepExpiredWork() {
        if (!workStorageUsed()) return;
        await withWorkStore('readwrite', (store) => {
            const request = store.openCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (cursor.value?.schemaVersion !== WORK_SCHEMA_VERSION || !isFreshWork(cursor.value)) cursor.delete();
                cursor.continue();
            };
        });
    }

    function canEncryptWork() {
        const subtle = global.crypto?.subtle;
        return global.isSecureContext !== false
            && typeof subtle?.generateKey === 'function'
            && typeof subtle?.encrypt === 'function'
            && typeof subtle?.decrypt === 'function'
            && typeof subtle?.exportKey === 'function'
            && typeof subtle?.importKey === 'function';
    }

    function base64UrlToBytes(text) {
        const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes;
    }

    // Binds each ciphertext to its entry and position so parts cannot be swapped.
    function workAad(id, part) {
        return new TextEncoder().encode(`genesis-id-work:${id}:${part}`);
    }

    async function sealWork(key, id, part, bytes) {
        const iv = global.crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await global.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: workAad(id, part) },
            key,
            bytes
        );
        return { iv, ciphertext };
    }

    async function openSealedWork(key, id, part, sealed) {
        if (!(sealed?.iv instanceof Uint8Array) || !(sealed?.ciphertext instanceof ArrayBuffer)) {
            throw new Error('Saved work is damaged.');
        }
        return global.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: sealed.iv, additionalData: workAad(id, part) },
            key,
            sealed.ciphertext
        );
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

    // Encrypts one file at a time, so peak memory is the ciphertext so far plus
    // a single plaintext copy (both bounded by WORK_MAX_BYTES).
    async function storeWork(entries) {
        if (!markWorkStorageUsed()) throw new Error('Work storage is unavailable.');
        const id = randomValue(24);
        const cryptoKey = await global.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
        const key = base64Url(new Uint8Array(await global.crypto.subtle.exportKey('raw', cryptoKey)));
        const sealedFiles = [];
        const manifest = [];
        for (const entry of entries) {
            const files = [];
            for (const file of entry.files) {
                const plain = new Uint8Array(await file.arrayBuffer());
                sealedFiles.push(await sealWork(cryptoKey, id, sealedFiles.length, plain));
                plain.fill(0);
                files.push({
                    name: typeof file.name === 'string' ? file.name : '',
                    type: file.type || '',
                    lastModified: Number.isFinite(file.lastModified) ? file.lastModified : Date.now()
                });
            }
            manifest.push({ id: entry.id, data: entry.data, files });
        }
        // Names, types and tool data are encrypted too; only timing metadata is clear.
        const sealedManifest = await sealWork(cryptoKey, id, 'manifest', new TextEncoder().encode(JSON.stringify(manifest)));
        await putWork(id, {
            schemaVersion: WORK_SCHEMA_VERSION,
            createdAt: Date.now(),
            manifest: sealedManifest,
            files: sealedFiles
        });
        return { id, key };
    }

    async function loadWork(ref) {
        const record = await takeWork(ref.id);
        if (!record || record.schemaVersion !== WORK_SCHEMA_VERSION || !isFreshWork(record)) {
            throw new Error('Saved work is unavailable.');
        }
        const cryptoKey = await global.crypto.subtle.importKey('raw', base64UrlToBytes(ref.key), { name: 'AES-GCM' }, false, ['decrypt']);
        const manifest = JSON.parse(new TextDecoder().decode(
            await openSealedWork(cryptoKey, ref.id, 'manifest', record.manifest)
        ));
        if (!Array.isArray(manifest) || !Array.isArray(record.files)) throw new Error('Saved work is damaged.');
        let index = 0;
        const entries = [];
        for (const entry of manifest) {
            if (typeof entry?.id !== 'string' || !Array.isArray(entry.files)) throw new Error('Saved work is damaged.');
            const files = [];
            for (const meta of entry.files) {
                const plain = await openSealedWork(cryptoKey, ref.id, index, record.files[index]);
                index += 1;
                files.push(new File([plain], String(meta?.name || 'file'), {
                    type: String(meta?.type || ''),
                    lastModified: Number(meta?.lastModified) || Date.now()
                }));
            }
            entries.push({ id: entry.id, files, data: entry.data ?? null });
        }
        return entries;
    }

    let activeConfirm = null;

    const CONFIRM_DETAILS = Object.freeze({
        files: 'Files you added will need to be added again.',
        edits: 'Your files will be restored, but unsaved edits will be lost.'
    });

    function confirmReload(reason = 'files') {
        if (activeConfirm) return activeConfirm;
        const detailText = CONFIRM_DETAILS[reason] || CONFIRM_DETAILS.files;
        activeConfirm = new Promise((resolve) => {
            const dialog = document.createElement('dialog');
            if (typeof dialog.showModal !== 'function') {
                resolve(global.confirm(`Connecting Genesis ID reloads this page. ${detailText}`));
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
            detail.textContent = detailText;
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

    // Returns whether to continue and the stored entry ({ id, key }) if any.
    async function preserveWork() {
        const active = providersWithWork();
        if (!active.length) return { proceed: true, work: null };
        let work = null;
        if (canEncryptWork()) {
            try {
                const entries = await snapshotWork(active);
                if (entries) work = await storeWork(entries);
            } catch {
                work = null;
            }
        }
        const edits = active.some(hasUnsavedChanges);
        if (work && !edits) return { proceed: true, work };
        const proceed = await confirmReload(work ? 'edits' : 'files');
        if (!proceed && work) await deleteWork(work.id).catch(() => {});
        return { proceed, work: proceed ? work : null };
    }

    // Deletes the previous attempt's entry. With `onlyForPath`, only when that
    // attempt started on this page (a restored page still holds its files).
    // Clears the pending transaction's work reference, but only while it still
    // names entry `id` (another Connect may have replaced it meanwhile).
    function detachPendingWork(id) {
        const current = readJsonStorage(PENDING_KEY);
        if (pendingWork(current)?.id !== id) return false;
        try {
            writeJsonStorage(PENDING_KEY, { ...current, work: null });
            return true;
        } catch {
            // The pending transaction stays valid; only its work reference stays.
            return false;
        }
    }

    // Deletes the previous attempt's entry before a new Connect.
    async function discardPendingWork() {
        const work = pendingWork(readJsonStorage(PENDING_KEY));
        if (!work) return;
        await deleteWork(work.id).catch(() => {});
        detachPendingWork(work.id);
    }

    // A page restored from the back/forward cache. Entries that belong to this
    // page come back if the page does not hold work (for example files carried
    // by "Try again" into an attempt the page never showed); if it does, the
    // page already has its files and the stored copy is deleted. A restore
    // signal for another page is dropped and its entry deleted.
    async function settleWorkAfterHistoryRestore() {
        const here = currentPath();
        const pageHasWork = providersWithWork().length > 0;
        const signal = takeRestoreSignal();
        if (signal) {
            if (signal.returnTo === here && !pageHasWork) await resumePreservedWork(signal.ref);
            else await deleteWork(signal.ref.id).catch(() => {});
        }
        const pending = readJsonStorage(PENDING_KEY);
        const work = pendingWork(pending);
        if (!work || pending.returnTo !== here) return;
        if (pageHasWork) {
            await deleteWork(work.id).catch(() => {});
            detachPendingWork(work.id);
        } else if (detachPendingWork(work.id)) {
            await resumePreservedWork(work);
        }
    }

    async function resumePreservedWork(ref) {
        let entries = null;
        try {
            entries = await loadWork(ref);
        } catch {
            // Missing, expired, damaged or undecryptable: the files are gone.
            await deleteWork(ref.id).catch(() => {});
            showWidgetNotice(RESTORE_FAILED);
            return;
        }
        workRestore = {
            entries,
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
        const carried = carriedWork;
        carriedWork = null;
        let work = null;
        if (carried && !providersWithWork().length) {
            if (!await touchWork(carried.id).catch(() => false)) {
                // The carried files expired or were swept: say so and let the
                // user decide, instead of signing in without them.
                await deleteWork(carried.id).catch(() => {});
                widgetNotice = RESTORE_FAILED;
                widgetNoticeHoldUntil = 0;
                return false;
            }
            work = { proceed: true, work: carried };
        } else {
            if (carried) await deleteWork(carried.id).catch(() => {});
            work = await preserveWork();
        }
        if (!work.proceed) return false;
        try {
            writeJsonStorage(PENDING_KEY, {
                schemaVersion: 1,
                appId: config.appId,
                callbackUri: config.callbackUri,
                state,
                verifier,
                returnTo: safeReturnTo(returnTo),
                work: work.work,
                createdAt: Date.now()
            });
        } catch (error) {
            if (work.work === carried && carried) void resumePreservedWork(carried);
            else if (work.work) await deleteWork(work.work.id).catch(() => {});
            throw error;
        }
        // Start the entry's lifetime with the transaction's, not before a
        // confirm dialog the user may have left open.
        if (work.work && work.work !== carried) await touchWork(work.work.id, { requireFresh: false }).catch(() => false);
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
        const work = pendingWork(pending);
        // Only this tab's own, fresh transaction gets its files back. A state
        // mismatch or an expired transaction deletes them.
        const ownsWork = stateMatches && isPendingFresh(pending);
        const settleWork = async () => {
            if (!work) return;
            if (ownsWork) writeRestoreSignal(work, returnTo);
            else await deleteWork(work.id).catch(() => {});
        };
        // After a failure the files go back to the page either way: "Back"
        // restores them and "Try again" carries them into the new attempt.
        const failure = async (message) => {
            await settleWork();
            return new GenesisIdError(message, { returnTo, canRetry: Boolean(pending) });
        };

        if (providerError !== null) {
            if (!stateMatches) throw await failure(INVALID_CALLBACK);
            writeSessionValue(NOTICE_KEY, providerError === 'access_denied' ? 'cancelled' : 'incomplete');
            // Cancelling sign-in should not cost the user their files.
            await settleWork();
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
        await settleWork();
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
        void settleWorkAfterHistoryRestore().catch(() => {});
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

    const resumingWork = consumeReturnSignals();
    // Any Editor load removes encrypted entries older than the pending
    // lifetime, after this page has claimed its own.
    void Promise.resolve(resumingWork)
        .catch(() => {})
        .then(() => sweepExpiredWork())
        .catch(() => {});
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { void mountAll(); }, { once: true });
    } else {
        void mountAll();
    }
})(window);
