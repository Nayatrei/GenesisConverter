const crypto = require('node:crypto');
const { test, expect } = require('@playwright/test');

const identityOrigin = 'https://id.genesisframeworks.com';
// Follow playwright.config.js so the suite also runs on a non-default PLAYWRIGHT_PORT.
const appOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '4173'}`;

function base64UrlJson(value) {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function idToken(payload) {
    return `${base64UrlJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlJson(payload)}.${'s'.repeat(64)}`;
}

function managedToken() {
    return idToken({
        sub: 'agent-editor',
        exp: Math.floor(Date.now() / 1000) + 3600,
        genesisApp: 'genesis-editor',
        genesisAgent: true
    });
}

async function mockAccount(page, {
    unlimited = false,
    available = 1_234_000_000,
    tier = 'pro',
    creditsInAccount = true,
    uid = 'agent-editor'
} = {}) {
    const projection = {
        unit: 'microcredit',
        microcreditsPerSpark: 1_000_000,
        available: unlimited ? 0 : available,
        reserved: 0,
        unlimited
    };
    let creditRequests = 0;
    await page.route(`${identityOrigin}/api/v1/account/me`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
            profile: { uid, displayName: '' },
            access: {
                status: 'active',
                tier,
                entitlements: unlimited ? ['testing.unlimited_sparks'] : []
            },
            ...(creditsInAccount ? { credits: projection } : {})
        })
    }));
    await page.route(`${identityOrigin}/api/v1/account/credits`, (route) => {
        creditRequests += 1;
        return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ credits: projection })
        });
    });
    return { creditRequests: () => creditRequests };
}

test('free converters remain usable without Genesis ID', async ({ page }) => {
    await page.goto('/3d-obj');

    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    await expect(page.locator('#import-btn')).toBeEnabled();
    await expect(page.locator('body')).not.toContainText(/microcredits?/i);
});

for (const tier of ['plus', 'pro']) {
    test(`${tier} includes Editor without additional fees or Spark charges`, async ({ page }) => {
        await mockAccount(page, { tier, available: 0 });
        await page.goto('/3d-obj');
        await page.evaluate(async (token) => window.GenesisId.useManagedIdToken(token), managedToken());
        await page.getByRole('button', { name: /Genesis ID.*Sparks/ }).click();
        await expect(page.getByText('Editor is included with Plus / Pro. No extra app fee or Spark deduction.')).toBeVisible();
        await expect(page.locator('#import-btn')).toBeEnabled();
    });
}

test('connection request binds app, exact callback, state, and S256 PKCE', async ({ page }) => {
    await page.route(`${identityOrigin}/**`, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Genesis ID test authorization</title>'
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);

    const authorizeUrl = new URL(page.url());
    expect(authorizeUrl.pathname).toBe('/login');
    expect(authorizeUrl.searchParams.has('prompt')).toBe(false);
    expect(authorizeUrl.searchParams.get('app_id')).toBe('genesis-editor');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${appOrigin}/auth/callback/`);
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorizeUrl.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await page.goBack();
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('genesis:id:pending:v1')));
    expect(pending.appId).toBe('genesis-editor');
    expect(pending.callbackUri).toBe(`${appOrigin}/auth/callback/`);
    expect(pending.state).toBe(authorizeUrl.searchParams.get('state'));
    expect(pending.verifier).toMatch(/^[A-Za-z0-9_-]{86}$/);
    const expectedChallenge = crypto.createHash('sha256').update(pending.verifier).digest('base64url');
    expect(authorizeUrl.searchParams.get('code_challenge')).toBe(expectedChallenge);
});

test('callback exchanges once and renders canonical Spark account state', async ({ page }) => {
    const firebaseUid = 'imported user@example.com';
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const code = 'c'.repeat(43);
    let exchangeBody;

    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, async (route) => {
        exchangeBody = route.request().postDataJSON();
        await route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ appId: 'genesis-editor', firebaseCustomToken: 'custom-editor-token' })
        });
    });
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ firebase: { apiKey: 'public-web-api-key' } })
    }));
    await page.route('https://identitytoolkit.googleapis.com/**', (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
            idToken: idToken({
                sub: firebaseUid,
                user_id: firebaseUid,
                exp: Math.floor(Date.now() / 1000) + 3600
            }),
            refreshToken: 'test-refresh-token',
            expiresIn: '3600',
            isNewUser: false
        })
    }));
    const accountMock = await mockAccount(page, { uid: firebaseUid });

    await page.goto('/');
    await page.evaluate(({ state, verifier }) => {
        sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
            schemaVersion: 1,
            appId: 'genesis-editor',
            callbackUri: `${location.origin}/auth/callback/`,
            state,
            verifier,
            returnTo: '/',
            createdAt: Date.now()
        }));
    }, { state, verifier });
    await page.goto(`/auth/callback/?code=${code}&state=${state}`);
    await page.waitForURL(/\/$/);

    await expect(page.getByRole('button', { name: /Genesis ID.*Pro.*1,234 Sparks/ })).toBeVisible();
    await page.getByRole('button', { name: /Genesis ID.*Pro.*1,234 Sparks/ }).click();
    await expect(page.getByRole('dialog', { name: 'Genesis ID account' })).toContainText('Pro · 1,234 Sparks');
    await expect(page.locator('body')).not.toContainText(/microcredits?/i);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('genesis:id:session:v1')).uid)).toBe(
        firebaseUid
    );
    expect(accountMock.creditRequests()).toBe(0);
    expect(exchangeBody).toEqual({
        appId: 'genesis-editor',
        redirectUri: `${appOrigin}/auth/callback/`,
        code,
        codeVerifier: verifier,
        state
    });
});

test('callback rejects a Firebase ID token without a valid subject or with a mismatched user_id', async ({ page }) => {
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const code = 'c'.repeat(43);
    let firebaseToken = idToken({
        exp: Math.floor(Date.now() / 1000) + 3600
    });
    let accountRequests = 0;

    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ appId: 'genesis-editor', firebaseCustomToken: 'custom-editor-token' })
    }));
    await page.route(`${identityOrigin}/api/v1/account/config`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ firebase: { apiKey: 'public-web-api-key' } })
    }));
    await page.route('https://identitytoolkit.googleapis.com/**', (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
            idToken: firebaseToken,
            refreshToken: 'test-refresh-token',
            expiresIn: '3600',
            isNewUser: false
        })
    }));
    await page.route(`${identityOrigin}/api/v1/account/me`, (route) => {
        accountRequests += 1;
        return route.abort();
    });

    await page.goto('/');
    await page.evaluate(({ state, verifier }) => {
        sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
            schemaVersion: 1,
            appId: 'genesis-editor',
            callbackUri: `${location.origin}/auth/callback/`,
            state,
            verifier,
            returnTo: '/',
            createdAt: Date.now()
        }));
    }, { state, verifier });
    await page.goto(`/auth/callback/?code=${code}&state=${state}`);

    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await expect(page.locator('#callback-status')).toContainText('Genesis ID returned an incomplete token.');
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:session:v1'))).toBeNull();
    expect(accountRequests).toBe(0);

    firebaseToken = idToken({
        sub: 'imported user@example.com',
        user_id: 'another-user',
        exp: Math.floor(Date.now() / 1000) + 3600
    });
    await page.goto('/');
    await page.evaluate(({ state, verifier }) => {
        sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
            schemaVersion: 1,
            appId: 'genesis-editor',
            callbackUri: `${location.origin}/auth/callback/`,
            state,
            verifier,
            returnTo: '/',
            createdAt: Date.now()
        }));
    }, { state, verifier });
    await page.goto(`/auth/callback/?code=${code}&state=${state}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:session:v1'))).toBeNull();
    expect(accountRequests).toBe(0);
});

test('fractional canonical Sparks are formatted without exposing microcredits', async ({ page }) => {
    const accountMock = await mockAccount(page, {
        available: 100_004_050_000,
        creditsInAccount: false
    });
    await page.goto('/');

    await page.evaluate(async (token) => window.GenesisId.useManagedIdToken(token), managedToken());
    await expect(page.getByRole('button', { name: /Genesis ID.*Pro.*100,004\.05 Sparks/ })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('100,004,050,000 Sparks');
    expect(accountMock.creditRequests()).toBeGreaterThan(0);
});

test('malformed and legacy credit projections expire the local session', async ({ page }) => {
    let credits = { balance: 1_234_000_000 };
    await page.route(`${identityOrigin}/api/v1/account/me`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
            profile: { uid: 'agent-editor', displayName: '' },
            access: { status: 'active', tier: 'pro', entitlements: [] }
        })
    }));
    await page.route(`${identityOrigin}/api/v1/account/credits`, (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ credits })
    }));

    await page.goto('/');
    const seedSession = async () => page.evaluate((idToken) => {
        sessionStorage.setItem('genesis:id:session:v1', JSON.stringify({
            schemaVersion: 1,
            uid: 'agent-editor',
            idToken,
            refreshToken: 'test-refresh-token',
            expiresAt: Date.now() + 3_600_000
        }));
    }, managedToken());

    await seedSession();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Your connection expired. Please connect again.');
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:session:v1'))).toBeNull();
    await expect(page.locator('body')).not.toContainText('1,234,000,000 Sparks');

    credits = {
        unit: 'microcredit',
        microcreditsPerSpark: 0,
        available: 1_234_000_000
    };
    await seedSession();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:session:v1'))).toBeNull();
});

test('callback rejects a mismatched state before contacting the gateway', async ({ page }) => {
    let exchangeRequests = 0;
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => {
        exchangeRequests += 1;
        return route.abort();
    });
    await page.goto('/');
    await page.evaluate(() => {
        sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
            schemaVersion: 1,
            appId: 'genesis-editor',
            callbackUri: `${location.origin}/auth/callback/`,
            state: 'expected-state',
            verifier: 'v'.repeat(43),
            returnTo: '/',
            createdAt: Date.now()
        }));
    });

    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=wrong-state`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    expect(exchangeRequests).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:pending:v1'))).toBeNull();
});

test('managed email-free Agent token shows unlimited Sparks and disconnects locally', async ({ page }) => {
    await mockAccount(page, { unlimited: true });
    await page.goto('/');

    await page.evaluate(async (token) => window.GenesisId.useManagedIdToken(token), managedToken());
    const accountButton = page.getByRole('button', { name: /Genesis ID.*Pro.*Unlimited Sparks/ });
    await expect(accountButton).toBeVisible();
    await accountButton.click();
    await page.getByRole('button', { name: 'Disconnect this device' }).click();

    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:session:v1'))).toBeNull();
});

test('managed token rejects another application before loading account data', async ({ page }) => {
    let accountRequests = 0;
    await page.route(`${identityOrigin}/api/v1/account/me`, (route) => {
        accountRequests += 1;
        return route.abort();
    });
    await page.goto('/');
    const wrongAppToken = idToken({
        sub: 'agent-chat',
        exp: Math.floor(Date.now() / 1000) + 3600,
        genesisApp: 'genesis-chat',
        genesisAgent: true
    });

    const error = await page.evaluate(async (token) => {
        try {
            await window.GenesisId.useManagedIdToken(token);
            return '';
        } catch (caught) {
            return caught instanceof Error ? caught.message : String(caught);
        }
    }, wrongAppToken);
    expect(error).toContain('not bound to this Agent application');
    expect(accountRequests).toBe(0);
});

test('local disconnect asks the next connection, once, to show the account chooser', async ({ page }) => {
    await mockAccount(page);
    await page.route(`${identityOrigin}/login**`, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Genesis ID test authorization</title>'
    }));
    await page.goto('/');
    await page.evaluate(async (token) => window.GenesisId.useManagedIdToken(token), managedToken());
    await page.getByRole('button', { name: /Genesis ID.*Sparks/ }).click();
    await page.getByRole('button', { name: 'Disconnect this device' }).click();
    // A new tab of the same browser honors the marker as well.
    expect(await page.evaluate(() => localStorage.getItem('genesis:id:select-account:v1'))).toBe('1');

    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    const first = new URL(page.url());
    expect(first.pathname).toBe('/login');
    expect(first.searchParams.get('prompt')).toBe('select_account');
    expect(first.searchParams.get('redirect_uri')).toBe(`${appOrigin}/auth/callback/`);

    await page.goto('/');
    expect(await page.evaluate(() => localStorage.getItem('genesis:id:select-account:v1'))).toBeNull();
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    expect(new URL(page.url()).searchParams.has('prompt')).toBe(false);
});

test('return navigation accepts only same-origin root-relative paths', async ({ page }) => {
    await page.goto('/');
    const results = await page.evaluate((vectors) => Object.fromEntries(
        vectors.map((vector) => [vector, window.GenesisId.safeReturnTo(vector)])
    ), [
        '//evil.com',
        '/.//evil.com',
        '/..//evil.com',
        '/%2e//evil.com',
        '/\\evil.com',
        '\\\\evil.com',
        '/x%0d%0a',
        '/x\u0000',
        'https://evil.com/x',
        'javascript:alert(1)',
        '/%2F%2Fevil.com',
        '/%5Cevil.com',
        '/auth/callback/',
        '/AUTH/Callback?code=x',
        '/pdf?qa=1#x',
        '/raster',
        '/guides/image-to-stl.html'
    ]);
    for (const vector of [
        '//evil.com', '/.//evil.com', '/..//evil.com', '/%2e//evil.com', '/\\evil.com', '\\\\evil.com', '/x%0d%0a', '/x\u0000',
        'https://evil.com/x', 'javascript:alert(1)', '/%2F%2Fevil.com', '/%5Cevil.com', '/auth/callback/',
        '/AUTH/Callback?code=x'
    ]) expect(results[vector], vector).toBe('/');
    expect(results['/pdf?qa=1#x']).toBe('/pdf?qa=1#x');
    expect(results['/raster']).toBe('/raster');
    expect(results['/guides/image-to-stl.html']).toBe('/guides/image-to-stl.html');
    for (const value of Object.values(results)) {
        expect(value.startsWith('//')).toBe(false);
        expect(value.startsWith('/\\')).toBe(false);
    }
});

test('returning from the ID portal through history re-enables Connect', async ({ page }) => {
    // A 204 answer cancels the navigation, leaving the document exactly as a
    // back/forward-cache restore would: the button disabled by the click.
    await page.route(`${identityOrigin}/**`, (route) => route.fulfill({ status: 204, body: '' }));
    await page.goto('/raster');
    const connect = page.getByRole('button', { name: 'Connect Genesis ID' });
    await connect.click();
    await expect(connect).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeEnabled();
    // A non-persisted pageshow (ordinary load) does not re-render.
    await page.evaluate(() => {
        document.querySelector('.genesis-id-connect').disabled = true;
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    });
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeDisabled();

    // Real history traversal, with or without the back/forward cache.
    await page.unroute(`${identityOrigin}/**`);
    await page.route(`${identityOrigin}/**`, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Genesis ID test authorization</title>'
    }));
    await page.goto('/raster');
    await page.getByRole('button', { name: 'Connect Genesis ID' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeEnabled();
});

async function seedPending(page, { state = 's'.repeat(43), returnTo = '/', createdAt = null } = {}) {
    await page.evaluate(({ state, returnTo, createdAt }) => {
        sessionStorage.setItem('genesis:id:pending:v1', JSON.stringify({
            schemaVersion: 1,
            appId: 'genesis-editor',
            callbackUri: `${location.origin}/auth/callback/`,
            state,
            verifier: 'v'.repeat(86),
            returnTo,
            createdAt: createdAt ?? Date.now()
        }));
    }, { state, returnTo, createdAt });
}

for (const [errorCode, notice] of [
    ['access_denied', 'Sign-in was cancelled.'],
    ['server_error', 'Genesis ID sign-in did not complete.']
]) {
    test(`callback error=${errorCode} with the pending state returns to the original page`, async ({ page }) => {
        let exchangeRequests = 0;
        await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => {
            exchangeRequests += 1;
            return route.abort();
        });
        const state = 'a'.repeat(43);
        await page.goto('/');
        await seedPending(page, { state, returnTo: '/pdf?qa=1#x' });
        const injected = encodeURIComponent('<b>INJECTED-DESCRIPTION</b>');
        await page.goto(`/auth/callback/?error=${errorCode}&state=${state}&error_description=${injected}`);
        await page.waitForURL((url) => url.pathname === '/pdf' && url.search === '?qa=1' && url.hash === '#x');

        const message = page.locator('.genesis-id-message');
        await expect(message).toHaveText(notice);
        await expect(message).toHaveAttribute('role', 'status');
        await expect(message).toHaveClass(/is-neutral/);
        await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeEnabled();
        await expect(page.locator('body')).not.toContainText('INJECTED-DESCRIPTION');
        await expect(page.locator('body')).not.toContainText(errorCode);
        expect(exchangeRequests).toBe(0);
        expect(await page.evaluate(() => [
            sessionStorage.getItem('genesis:id:pending:v1'),
            sessionStorage.getItem('genesis:id:notice:v1'),
            sessionStorage.getItem('genesis:id:session:v1')
        ])).toEqual([null, null, null]);

        // The notice is one-shot.
        await page.reload();
        await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeVisible();
        await expect(page.locator('.genesis-id-message')).toHaveCount(0);
    });
}

test('callback error with a mismatched or missing state shows the error page', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');
    await seedPending(page, { state: 'b'.repeat(43), returnTo: '/raster' });
    await page.goto(`/auth/callback/?error=access_denied&state=${'c'.repeat(43)}&error_description=INJECTED-TEXT`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await expect(page.locator('#callback-status')).toContainText('Genesis ID callback is invalid or expired. Please start again.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('body')).not.toContainText('INJECTED-TEXT');
    await expect(page.locator('body')).not.toContainText('access_denied');
    expect(new URL(page.url()).pathname).toBe('/auth/callback/');
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:notice:v1'))).toBeNull();

    await page.goto(`/auth/callback/?error=access_denied&state=${'c'.repeat(43)}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to Genesis Editor' })).toHaveAttribute('href', '/');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
});

test('callback cancellation never follows an unsafe stored return path', async ({ page }) => {
    const state = 'd'.repeat(43);
    await page.goto('/');
    await seedPending(page, { state, returnTo: '/.//evil.com' });
    await page.goto(`/auth/callback/?error=access_denied&state=${state}`);
    await page.waitForURL((url) => url.pathname === '/');
    expect(new URL(page.url()).origin).toBe(appOrigin);
    await expect(page.locator('.genesis-id-message')).toHaveText('Sign-in was cancelled.');
});

test('an expired callback offers a way back to the original page and a fresh retry', async ({ page }) => {
    let exchangeRequests = 0;
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => {
        exchangeRequests += 1;
        return route.abort();
    });
    await page.route(`${identityOrigin}/login**`, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Genesis ID test authorization</title>'
    }));
    const state = 'e'.repeat(43);
    await page.goto('/');
    await seedPending(page, { state, returnTo: '/raster?qa=1', createdAt: Date.now() - 11 * 60 * 1000 });
    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${state}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    expect(exchangeRequests).toBe(0);
    await expect(page.getByRole('link', { name: 'Back to Genesis Editor' })).toHaveAttribute('href', '/raster?qa=1');
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:pending:v1'))).toBeNull();

    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL((url) => url.origin === identityOrigin);
    const authorizeUrl = new URL(page.url());
    expect(authorizeUrl.pathname).toBe('/login');
    const newState = authorizeUrl.searchParams.get('state');
    expect(newState).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newState).not.toBe(state);

    // Chrome may skip a history entry that navigated without user activation, so
    // read this tab's state from a fresh visit instead of relying on Back.
    await page.goto('/raster');
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('genesis:id:pending:v1')));
    expect(pending.returnTo).toBe('/raster?qa=1');
    expect(pending.state).toBe(newState);
    // The retry signal is one-shot: returning does not start another connection.
    expect(await page.evaluate(() => sessionStorage.getItem('genesis:id:retry:v1'))).toBeNull();
    await expect(page.getByRole('button', { name: 'Connect Genesis ID' })).toBeEnabled();
});

test('a failed code exchange keeps the original page for the error link', async ({ page }) => {
    await page.route(`${identityOrigin}/api/v1/auth/sso/exchange`, (route) => route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'INJECTED-GATEWAY-TEXT' } })
    }));
    const state = 'f'.repeat(43);
    await page.goto('/');
    await seedPending(page, { state, returnTo: '/annotate' });
    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${state}`);
    await expect(page.locator('#callback-status')).toContainText('Genesis ID sign-in code is invalid or expired.');
    await expect(page.locator('body')).not.toContainText('INJECTED-GATEWAY-TEXT');
    await expect(page.getByRole('link', { name: 'Back to Genesis Editor' })).toHaveAttribute('href', '/annotate');
    await page.getByRole('link', { name: 'Back to Genesis Editor' }).click();
    await page.waitForURL((url) => url.pathname === '/annotate');
});

test('Connect is a 44px touch target with readable text in the compact header only', async ({ page }) => {
    for (const [width, height, compact] of [[375, 812, true], [320, 700, true], [1440, 1000, false]]) {
        await page.setViewportSize({ width, height });
        for (const route of ['/', '/raster']) {
            await page.goto(route);
            const metrics = await page.getByRole('button', { name: 'Connect Genesis ID' }).evaluate((button) => {
                const box = button.getBoundingClientRect();
                return {
                    height: box.height,
                    right: box.right,
                    fontSize: Number.parseFloat(getComputedStyle(button).fontSize),
                    overflow: document.documentElement.scrollWidth > innerWidth
                };
            });
            expect(metrics.overflow, `${route} at ${width}`).toBe(false);
            expect(metrics.right, `${route} at ${width}`).toBeLessThanOrEqual(width);
            if (compact) {
                expect(metrics.height, `${route} at ${width}`).toBeGreaterThanOrEqual(44);
                expect(metrics.fontSize, `${route} at ${width}`).toBeGreaterThanOrEqual(12);
            } else {
                expect(metrics.height, `${route} at ${width}`).toBeLessThanOrEqual(42);
            }
        }
    }
});

test('the callback page still offers a way back when genesis-id.js fails to load', async ({ page }) => {
    await page.route('**/genesis-id.js*', (route) => route.abort());
    await page.goto(`/auth/callback/?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`);
    await expect(page.getByRole('heading', { name: 'Could not connect Genesis ID' })).toBeVisible();
    await expect(page.locator('#callback-status')).toContainText('Genesis ID could not load. Please try again.');
    await expect(page.getByRole('link', { name: 'Back to Genesis Editor' })).toHaveAttribute('href', '/');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
});
