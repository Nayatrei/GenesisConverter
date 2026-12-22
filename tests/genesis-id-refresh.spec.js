const { test, expect } = require('@playwright/test');

const identityOrigin = 'https://id.genesisframeworks.com';
const sessionKey = 'genesis:id:session:v1';
const included = 'Editor is included with Plus / Pro. No extra app fee or Spark deduction.';

function syntheticToken(uid) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'RS256' })}.${encode({ sub: uid, user_id: uid, exp: 4_000_000_000 })}.synthetic-local-fixture`;
}

function account(uid = 'local-editor-a', tier = 'plus', available = 0) {
    return {
        profile: { uid, displayName: uid },
        access: { uid, status: 'active', tier, recomputeAt: '2026-09-01T00:00:00.000Z' },
        credits: { unit: 'microcredit', microcreditsPerSpark: 1_000_000, available, unlimited: false }
    };
}

async function pauseClock(page) {
    // install() alone still advances with wall time between browser commands.
    // Freeze before creating any account timers so loaded CI cannot cross a deadline early.
    await page.clock.install({ time: new Date('2030-01-01T00:00:00.000Z') });
    await page.clock.pauseAt(new Date('2030-01-01T01:00:00.000Z'));
}

async function installSession(page, uid = 'local-editor-a', options = {}) {
    await page.evaluate(({ key, uid, token, options }) => {
        sessionStorage.setItem(key, JSON.stringify({
            schemaVersion: 1, uid, idToken: token, refreshToken: '',
            expiresAt: Date.now() + 3_600_000, ...options
        }));
        return window.GenesisId.mountAll();
    }, { key: sessionKey, uid, token: syntheticToken(uid), options });
}

async function stubAccount(page) {
    const state = { response: account(), requests: 0, status: 200, pending: null };
    // Every non-local request is intercepted. These tests never authenticate or contact a provider.
    await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
    });
    await page.route(`${identityOrigin}/api/v1/account/me`, async (route) => {
        state.requests += 1;
        const response = state.response;
        const status = state.status;
        if (state.pending) await state.pending;
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) });
    });
    await page.goto('/3d-obj');
    return state;
}

test('card open refreshes Plus to Free and keeps zero-Spark local tools usable', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    await expect(page.getByRole('button', { name: /Genesis ID.*Plus.*0 Sparks/ })).toBeVisible();
    state.response = account('local-editor-a', 'free', 0);
    await page.getByRole('button', { name: /Genesis ID.*Plus/ }).click();
    await expect(page.getByRole('dialog')).toContainText('Free · 0 Sparks');
    await expect(page.getByText(included)).toHaveCount(0);
    await expect(page.locator('#import-btn')).toBeEnabled();
    expect(state.requests).toBe(2);
});

test('callback-only document does not start a competing widget account refresh', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    await page.goto('/auth/callback/');
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await page.evaluate(async () => {
        await window.GenesisId.mountAll();
        window.dispatchEvent(new Event('focus'));
    });
    expect(state.requests).toBe(1);
    expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-a');
});

test('focus and visibility resume coalesce into one request and update the balance', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    state.response = account('local-editor-a', 'pro', 42_000_000);
    await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
    });
    await expect(page.getByRole('button', { name: /Genesis ID.*Pro.*42 Sparks/ })).toBeVisible();
    expect(state.requests).toBe(2);
});

test('bounded visible polling updates an expired tier without treating past recomputeAt as a deadline', async ({ page }) => {
    const state = await stubAccount(page);
    await pauseClock(page);
    await installSession(page);
    state.response = account('local-editor-a', 'free');
    await page.clock.runFor(59_000);
    expect(state.requests).toBe(1);
    await page.clock.runFor(1_000);
    await expect(page.getByRole('button', { name: /Genesis ID.*Free.*0 Sparks/ })).toBeVisible();
    expect(state.requests).toBe(2);
});

for (const failure of ['suspended', 'unauthorized', 'forbidden', 'wrong-uid']) {
    test(`${failure} removes stale paid copy but preserves anonymous tools`, async ({ page }) => {
        const state = await stubAccount(page);
        await installSession(page);
        if (failure === 'suspended') state.response.access.status = 'suspended';
        if (failure === 'unauthorized') state.status = 401;
        if (failure === 'forbidden') state.status = 403;
        if (failure === 'wrong-uid') state.response = account('another-user');
        await page.getByRole('button', { name: /Genesis ID.*Plus/ }).click();
        await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
        await expect(page.getByText(included)).toHaveCount(0);
        expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
        await expect(page.locator('body')).toContainText('Your connection expired. Please connect again.');
        await expect(page.locator('#import-btn')).toBeEnabled();
    });
}

const transientNote = "Couldn't refresh account details. Retrying\u2026";

for (const failure of ['server-error', 'offline']) {
    test(`${failure} keeps the connection, hides stale paid copy and retries with backoff`, async ({ page }) => {
        const state = await stubAccount(page);
        await pauseClock(page);
        await installSession(page);
        await expect(page.getByRole('button', { name: /Genesis ID.*Plus/ })).toBeVisible();
        let offline = failure === 'offline';
        if (failure === 'server-error') state.status = 503;
        if (offline) {
            await page.route(`${identityOrigin}/api/v1/account/me`, (route) => {
                if (!offline) return route.fallback();
                state.requests += 1;
                return route.abort('internetdisconnected');
            });
        }
        await page.locator('[data-genesis-id-trigger]').click();
        await expect.poll(() => state.requests).toBe(2);
        await expect(page.getByRole('button', { name: /Genesis ID/ }).first()).toContainText(transientNote);
        await expect(page.getByRole('dialog')).toContainText(transientNote);
        await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toHaveCount(0);
        await expect(page.getByText(included)).toHaveCount(0);
        expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-a');
        await expect(page.locator('#import-btn')).toBeEnabled();

        // Bounded backoff: first retry after 2s, the next after 4s.
        await page.clock.runFor(1_900);
        expect(state.requests).toBe(2);
        await page.clock.runFor(200);
        await expect.poll(() => state.requests).toBe(3);
        await page.clock.runFor(3_900);
        expect(state.requests).toBe(3);

        state.status = 200;
        offline = false;
        state.response = account('local-editor-a', 'pro', 9_000_000);
        await page.clock.runFor(200);
        await expect.poll(() => state.requests).toBe(4);
        await expect(page.getByRole('button', { name: /Genesis ID.*Pro.*9 Sparks/ })).toBeVisible();
    });
}

test('an account request that times out keeps the session', async ({ page }) => {
    const state = await stubAccount(page);
    await pauseClock(page);
    await installSession(page);
    let release;
    state.pending = new Promise((resolve) => { release = resolve; });
    await page.locator('[data-genesis-id-trigger]').click();
    await expect.poll(() => state.requests).toBe(2);
    await page.clock.runFor(15_000);
    await expect(page.getByRole('dialog')).toContainText(transientNote);
    expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-a');
    release();
});

for (const [label, status, body, keeps] of [
    ['rejected refresh token', 400, { error: { code: 400, message: 'INVALID_REFRESH_TOKEN', status: 'INVALID_ARGUMENT' } }, false],
    ['disabled user', 400, { error: { code: 400, message: 'USER_DISABLED' } }, false],
    ['expired credential with detail', 400, { error: { code: 400, message: 'TOKEN_EXPIRED : The user must sign in again.' } }, false],
    ['deleted user', 400, { error: { code: 400, message: 'USER_NOT_FOUND' } }, false],
    ['missing refresh token', 400, { error: { code: 400, message: 'MISSING_REFRESH_TOKEN' } }, false],
    ['unavailable token service', 503, { error: { code: 503, message: 'UNAVAILABLE' } }, true],
    ['invalid grant type', 400, { error: { code: 400, message: 'INVALID_GRANT_TYPE' } }, true],
    ['project mismatch', 400, { error: { code: 400, message: 'PROJECT_NUMBER_MISMATCH' } }, true],
    ['400 without a code', 400, '<html>Bad Request</html>', true],
    ['200 HTML error page', 200, '<html>Proxy error</html>', true],
    ['200 truncated JSON', 200, '{"id_token":"abc', true]
]) {
    test(`securetoken ${label} ${keeps ? 'keeps' : 'clears'} the session`, async ({ page }) => {
        const state = await stubAccount(page);
        await installSession(page);
        await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
            contentType: 'application/json', body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
        }));
        await page.route('https://securetoken.googleapis.com/**', (route) => route.fulfill({
            status,
            contentType: typeof body === 'string' ? 'text/html' : 'application/json',
            body: typeof body === 'string' ? body : JSON.stringify(body)
        }));
        await page.evaluate((key) => {
            const session = JSON.parse(sessionStorage.getItem(key));
            session.expiresAt = Date.now() + 30_000;
            session.refreshToken = 'synthetic-local-refresh';
            sessionStorage.setItem(key, JSON.stringify(session));
        }, sessionKey);
        await page.locator('[data-genesis-id-trigger]').click();
        if (keeps) {
            await expect(page.getByRole('dialog')).toContainText(transientNote);
            expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-a');
        } else {
            await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
            expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
        }
        expect(state.requests).toBe(1);
    });
}

test('single flight across card, focus and multiple slots cannot resurrect local signout', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    let release;
    state.pending = new Promise((resolve) => { release = resolve; });
    await page.getByRole('button', { name: /Genesis ID.*Plus/ }).click();
    await expect.poll(() => state.requests).toBe(2);
    await page.evaluate(() => {
        const extra = document.createElement('div');
        extra.dataset.genesisIdSlot = '';
        document.body.append(extra);
        window.refreshTestCompletion = window.GenesisId.mountAll();
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('button', { name: 'Disconnect this device' }).click();
    release();
    await page.evaluate(() => window.refreshTestCompletion);
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toHaveCount(2);
    await expect(page.getByText(included)).toHaveCount(0);
    expect(state.requests).toBe(2);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
});

for (const lateStatus of [200, 403]) {
    test(`late ${lateStatus} account response cannot overwrite or clear a different UID session`, async ({ page }) => {
        const state = await stubAccount(page);
        await installSession(page);
        let release;
        state.status = lateStatus;
        state.pending = new Promise((resolve) => { release = resolve; });
        await page.getByRole('button', { name: /Genesis ID.*Plus/ }).click();
        await expect.poll(() => state.requests).toBe(2);
        await page.evaluate(() => { window.refreshTestCompletion = window.GenesisId.mountAll(); });
        state.pending = null;
        state.status = 200;
        state.response = account('local-editor-b', 'free', 7_000_000);
        await installSession(page, 'local-editor-b');
        release();
        await page.evaluate(() => window.refreshTestCompletion);
        await expect(page.getByRole('button', { name: /Genesis ID.*Free.*7 Sparks/ })).toBeVisible();
        await expect(page.getByRole('dialog')).toContainText('local-editor-b');
        expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-b');
        await expect(page.getByText(included)).toHaveCount(0);
    });
}

test('official token refresh remains single flight and cannot persist after signout', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    let release;
    let refreshRequests = 0;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
    }));
    await page.route('https://securetoken.googleapis.com/**', async (route) => {
        refreshRequests += 1;
        await pending;
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
            id_token: syntheticToken('local-editor-a'), user_id: 'local-editor-a',
            refresh_token: 'synthetic-local-refresh', expires_in: '3600'
        }) });
    });
    await page.evaluate((key) => {
        const session = JSON.parse(sessionStorage.getItem(key));
        session.expiresAt = Date.now() + 30_000;
        session.refreshToken = 'synthetic-local-refresh';
        sessionStorage.setItem(key, JSON.stringify(session));
    }, sessionKey);
    await page.getByRole('button', { name: /Genesis ID.*Plus/ }).click();
    await expect.poll(() => refreshRequests).toBe(1);
    await page.evaluate(() => { window.refreshTestCompletion = window.GenesisId.mountAll(); });
    await page.getByRole('button', { name: 'Disconnect this device' }).click();
    release();
    await page.evaluate(() => window.refreshTestCompletion);
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
    expect(refreshRequests).toBe(1);
    expect(state.requests).toBe(1);
});

test('hidden tabs defer polling I/O until visibility resume', async ({ page }) => {
    const state = await stubAccount(page);
    await pauseClock(page);
    await installSession(page);
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }));
    state.response = account('local-editor-a', 'free');
    await page.clock.runFor(180_000);
    expect(state.requests).toBe(1);
    await expect(page.getByText(included)).toHaveCount(0);
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(100);
    await expect(page.getByRole('button', { name: /Genesis ID.*Free.*0 Sparks/ })).toBeVisible();
    expect(state.requests).toBe(2);
});

test('hiding during the resume debounce cancels or refuses the delayed refresh', async ({ page }) => {
    const state = await stubAccount(page);
    await pauseClock(page);
    await installSession(page);
    for (const emitVisibility of [true, false]) {
        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: false });
            window.dispatchEvent(new Event('focus'));
        });
        await page.clock.runFor(50);
        await page.evaluate((emitVisibility) => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            if (emitVisibility) document.dispatchEvent(new Event('visibilitychange'));
        }, emitVisibility);
        await page.clock.runFor(150);
        expect(state.requests).toBe(1);
    }
    state.response = account('local-editor-a', 'free');
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(100);
    await expect(page.getByRole('button', { name: /Genesis ID.*Free/ })).toBeVisible();
    expect(state.requests).toBe(2);
});

test('fresh DOM preserves keyboard focus on trigger, portal and disconnect during refresh', async ({ page }) => {
    const state = await stubAccount(page);
    await pauseClock(page);
    await installSession(page);
    const trigger = page.locator('[data-genesis-id-trigger]');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => state.requests).toBe(2);
    await expect(page.getByText(included)).toBeVisible();
    await expect(trigger).toBeFocused();
    for (const selector of ['[data-genesis-id-portal]', '[data-genesis-id-disconnect]']) {
        await page.locator(selector).focus();
        const count = state.requests;
        await page.clock.runFor(60_000);
        await expect.poll(() => state.requests).toBe(count + 1);
        await expect(page.getByText(included)).toBeVisible();
        await expect(page.locator(selector)).toBeFocused();
    }
});

test('late refresh does not steal focus back from a converter control', async ({ page }) => {
    const state = await stubAccount(page);
    await installSession(page);
    let release;
    state.pending = new Promise((resolve) => { release = resolve; });
    await page.locator('[data-genesis-id-trigger]').click();
    await expect.poll(() => state.requests).toBe(2);
    await page.evaluate(() => { window.refreshTestCompletion = window.GenesisId.mountAll(); });
    await page.locator('#import-btn').focus();
    release();
    await page.evaluate(() => window.refreshTestCompletion);
    await expect(page.locator('#import-btn')).toBeFocused();
});

for (const uid of ['local-editor-a', 'unexpected-user']) {
    test(`official token refresh verifies the same UID: ${uid}`, async ({ page }) => {
        const state = await stubAccount(page);
        await installSession(page);
        let refreshRequests = 0;
        await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
            contentType: 'application/json', body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
        }));
        await page.route('https://securetoken.googleapis.com/**', (route) => {
            refreshRequests += 1;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({
                id_token: syntheticToken(uid), user_id: uid,
                refresh_token: 'synthetic-local-refresh-rotated', expires_in: '3600'
            }) });
        });
        await page.evaluate((key) => {
            const session = JSON.parse(sessionStorage.getItem(key));
            session.expiresAt = Date.now() + 30_000;
            session.refreshToken = 'synthetic-local-refresh';
            sessionStorage.setItem(key, JSON.stringify(session));
        }, sessionKey);
        await page.locator('[data-genesis-id-trigger]').click();
        if (uid === 'local-editor-a') {
            await expect(page.getByText(included)).toBeVisible();
            expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).refreshToken, sessionKey)).toBe('synthetic-local-refresh-rotated');
            expect(state.requests).toBe(2);
        } else {
            await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
            expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
            expect(state.requests).toBe(1);
        }
        expect(refreshRequests).toBe(1);
    });
}

for (const [label, body] of [
    ['an HTML page', '<html>Gateway maintenance</html>'],
    ['a truncated JSON body', '{"profile":{"uid":"local-editor-a"'],
    ['an empty body', '']
]) {
    test(`a 200 account response with ${label} keeps the session`, async ({ page }) => {
        const state = await stubAccount(page);
        await installSession(page);
        await expect(page.getByRole('button', { name: /Genesis ID.*Plus/ })).toBeVisible();
        await page.route(`${identityOrigin}/api/v1/account/me`, (route) => {
            state.requests += 1;
            return route.fulfill({ status: 200, contentType: 'text/html', body });
        });
        await page.locator('[data-genesis-id-trigger]').click();
        await expect(page.getByRole('dialog')).toContainText(transientNote);
        await expect(page.getByText(included)).toHaveCount(0);
        expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).uid, sessionKey)).toBe('local-editor-a');
        expect(state.requests).toBe(2);
    });
}

for (const [label, query, seedPending] of [
    ['without a pending transaction', `error=access_denied&state=${'f'.repeat(43)}`, false],
    ['with a different pending state', `error=server_error&state=${'f'.repeat(43)}`, true]
]) {
    test(`a forged ?error= callback ${label} leaves the connected session alone`, async ({ page }) => {
        await stubAccount(page);
        await installSession(page);
        await expect(page.getByRole('button', { name: /Genesis ID.*Plus/ })).toBeVisible();
        const before = await page.evaluate((key) => sessionStorage.getItem(key), sessionKey);
        if (seedPending) {
            await page.evaluate(() => sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
                schemaVersion: 1,
                appId: 'genesis-editor',
                callbackUri: new URL('/auth/callback/', location.origin).toString(),
                state: 'p'.repeat(43),
                verifier: 'v'.repeat(86),
                returnTo: '/3d-obj',
                work: null,
                createdAt: Date.now()
            })));
        }
        await page.goto(`/auth/callback/?${query}`);
        await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
        expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBe(before);
        expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:notice:v1'))).toBeNull();
        await page.getByRole('link', { name: 'Back to Genesis Editor' }).click();
        await expect(page.getByRole('button', { name: /Genesis ID.*Plus/ })).toBeVisible();
        await expect(page.locator('.genesis-id-message')).toHaveCount(0);
    });
}

test('three consecutive non-credential 4xx refresh errors end the connection', async ({ page }) => {
    await stubAccount(page);
    await installSession(page);
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
    }));
    let refreshes = 0;
    await page.route('https://securetoken.googleapis.com/**', (route) => {
        refreshes += 1;
        return route.fulfill({
            status: 400, contentType: 'application/json',
            body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } })
        });
    });
    await page.evaluate((key) => {
        const session = JSON.parse(sessionStorage.getItem(key));
        session.expiresAt = Date.now() + 30_000;
        session.refreshToken = 'synthetic-local-refresh';
        sessionStorage.setItem(key, JSON.stringify(session));
    }, sessionKey);
    await page.locator('[data-genesis-id-trigger]').click();
    await expect(page.getByRole('dialog')).toContainText(transientNote);
    await page.evaluate(() => window.GenesisId.mountAll());
    await page.evaluate(() => window.GenesisId.mountAll());
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Your connection expired. Please connect again.');
    expect(await page.evaluate((key) => sessionStorage.getItem(key), sessionKey)).toBeNull();
    expect(refreshes).toBeGreaterThanOrEqual(3);
});

test('network failures with an expired token end the connection after 30 minutes, not before', async ({ page }) => {
    await stubAccount(page);
    await pauseClock(page);
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ firebase: { apiKey: 'public-local-fixture' } })
    }));
    await page.route('https://securetoken.googleapis.com/**', (route) => route.abort('internetdisconnected'));
    await installSession(page, 'local-editor-a', {
        refreshToken: 'synthetic-local-refresh',
        expiresAt: new Date('2030-01-01T00:30:00.000Z').getTime()
    });
    await expect(page.getByRole('button', { name: /Genesis ID/ }).first()).toContainText(transientNote);
    for (let minute = 5; minute <= 25; minute += 5) {
        await page.clock.runFor(5 * 60_000);
        await page.waitForTimeout(150);
    }
    // 25 minutes of failures: still connected.
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toHaveCount(0);
    await page.clock.runFor(6 * 60_000);
    await page.waitForTimeout(150);
    await page.clock.runFor(60_000);
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Your connection expired. Please connect again.');
});
