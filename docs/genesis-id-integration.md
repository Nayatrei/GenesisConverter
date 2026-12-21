# Genesis Editor — Genesis ID integration

Genesis Editor (`GenesisImageConverter`) keeps every local converter free and
usable without an account. Genesis ID is an optional connection that exposes a
user's current tier and whole-Spark balance and records this app in the central
connected-app list.

Plus and Pro benefits include Editor with no additional fee and no Spark
deduction. The account card reads the active tier from canonical account access
and labels this inclusion. Existing public local converters remain free; this
benefit does not introduce an anonymous/Free paywall. A future paid-only feature
requires a separately approved access policy, not a browser-only tier check.

## Fixed client contract

- App ID: `genesis-editor`
- Production origin: `https://editor.genesisframeworks.com`
- Exact production callback: `https://editor.genesisframeworks.com/auth/callback/`
  (trailing slash; the gateway matches it exactly)
- Identity/gateway origin: `https://id.genesisframeworks.com`
- Authorize URL: `https://id.genesisframeworks.com/login` (the portal serves `/`
  and `/login` with the same handler; the Editor uses `/login`)
- Protocol: authorization code + S256 PKCE + random state
- PKCE verifier: 64 random bytes, 86 base64url characters (the gateway accepts
  43–128); state: 32 random bytes
- Pending verifier/state storage: per-tab `sessionStorage`
  (`genesis:id:pending:v1`, 10-minute lifetime)
- Connected Firebase session storage: per-tab `sessionStorage`
  (`genesis:id:session:v1`)

## Gateway configuration

The production callback is hard-coded in GenesisChat
`server/src/config.ts` `OFFICIAL_SSO_CLIENTS`:

```ts
'genesis-editor': [
  'https://editor.genesisframeworks.com/auth/callback/',
],
```

No environment change is needed for production SSO. `SSO_CLIENTS_JSON` is only
an optional, additive merge on top of the official list (and, outside
production, the local list); it cannot remove the official callback.

Local callbacks come from `LOCAL_SSO_CLIENTS` in the same file. It is merged only
when `NODE_ENV` is not `production`. The Editor's local entry is exactly:

```ts
'genesis-editor': [
  'http://127.0.0.1:4173/auth/callback/',
],
```

So local SSO works only against a non-production gateway, and only from
`http://127.0.0.1:4173` (`npm start`). Playwright runs on other ports stub every
Genesis ID request and never reach a gateway.

CORS: `config.ts` has no separate official CORS list. The gateway's allowed
origins are the union of `CORS_ORIGINS`, its own `IDENTITY_ORIGIN`, and the
origin of every registered browser SSO callback (official, local outside
production, and `SSO_CLIENTS_JSON`; native-app clients such as `tc-legends` are
excluded). `https://editor.genesisframeworks.com` is therefore allowed because
of its official callback, and `http://127.0.0.1:4173` is allowed on a
non-production gateway. Production rejects loopback and non-HTTPS origins.

The checked-in `genesis-id-*` meta values are public routing configuration, not
credentials. Firebase Web API configuration is read from the public Genesis ID
config endpoint only when a token must be exchanged or refreshed.

## Browser connection and logout

Select **Connect Genesis ID**. The Editor creates the PKCE verifier and a
separate random state, stores them only for the current tab, and sends the
challenge to `https://id.genesisframeworks.com/login`. The callback requires the
exact state, app ID, callback URI, pending lifetime, and one-time central code
before it accepts a Firebase custom token.

Return navigation is restricted to a same-origin, root-relative path. The
stored return path must start with a single `/`; `//host`, `/\host`, any
backslash, raw or percent-encoded control characters, and anything whose URL
normalization escapes the origin (for example `/.//evil.com`, which normalizes
to `//evil.com`) fall back to `/`. `/auth/callback` is never a return target.

**Disconnect this device** clears the Editor's per-tab session. It does not
revoke the user's other Genesis applications. Account-wide session revocation
remains available from the Genesis ID membership portal. Disconnect also leaves
a one-shot marker in `localStorage` (`genesis:id:select-account:v1`, value `1`,
no account data) so the next connection, in this or a new tab, adds
`prompt=select_account` and the portal shows its account chooser. The marker is
removed when that connection starts. localStorage was chosen over
sessionStorage so a new tab also honors it. Portals that do not know the
parameter ignore it, so the order of the Editor and portal deployments does not
matter.

If the user presses Back on the portal, the Editor page may come back from the
browser's back/forward cache. The widget re-renders on `pageshow` (persisted)
so Connect is enabled again. A stale pending transaction may remain; the next
Connect replaces it.

### Cancel and callback errors

When the user cancels in the portal, Genesis ID returns
`/auth/callback/?error=access_denied&state=…`. The callback reads the pending
transaction first and compares the state in constant time:

- Matching state with any `error`: the pending transaction is cleared and the
  user returns to the original page. A one-shot `sessionStorage` signal (never
  the URL) makes the widget show a neutral **Sign-in was cancelled.** for
  `access_denied` or **Genesis ID sign-in did not complete.** for any other
  code.
- `error`, `error_description` and any other URL-supplied text are never
  rendered.
- No pending transaction, or a mismatched state: the error page is shown and
  the stored session (if any) is left untouched.

On the error page (invalid or expired code, failed exchange, mismatched
state), the original return path is kept before the pending transaction is
cleared. **Back to Genesis Editor** returns there, and **Try again** replaces the
spent callback URL with that page, which then starts a new connection (new
state and verifier) through a one-shot, 60-second `sessionStorage` signal.
Without a pending transaction the link falls back to `/` and Try again is
hidden. If `/genesis-id.js` itself fails to load, the callback page still shows
the error with **Back to Genesis Editor** pointing at `/`.

### Keeping the user's work across the round trip

Connecting leaves the page and returns with a fresh page load. Tools register a
small provider with the widget:

```js
window.GenesisId.registerWorkProvider(id, {
    hasWork(),            // synchronous: is anything loaded?
    hasUnsavedChanges(),  // optional, synchronous: in-memory edits that are not kept
    snapshot(),           // Promise<{ files: File[], data?: JSON-safe } | null>
    restore({ files, data })
});
```

Before leaving, every provider with work is snapshotted. If WebCrypto is
available and all of it fits within 50 MB, the original input files are
encrypted and stored in this origin's IndexedDB (`genesis-id-work`):

- Connect generates a random AES-256-GCM key. Each file, and a manifest with
  the file names, types and tool data, is encrypted with a fresh 96-bit IV and
  bound to its entry and position. The entry is named by a random id, not the
  OAuth state; only `schemaVersion`, `createdAt` and ciphertext are stored.
- The key is kept only in this tab's `sessionStorage`: in the pending
  transaction, then in the one-shot restore signal the callback writes for the
  returning page. It never goes to IndexedDB, `localStorage`, URLs or another
  origin.
- Files are encrypted one at a time, so peak extra memory is the ciphertext so
  far plus one plaintext copy, each at most 50 MB.

After a completed or cancelled sign-in the returning page reads and deletes the
entry in one transaction, decrypts it, and feeds the files back through the
tool's normal input path. Back from the portal restores the same entry when the
page reloads instead of coming from the back/forward cache. Tool settings are
not restored.

After a failed exchange (invalid or expired code, network or 5xx) with a
matching, fresh transaction the entry is kept: **Back to Genesis Editor**
restores the files, and **Try again** carries the same entry into the new
attempt (its lifetime restarts). A mismatched or missing state, or an expired
transaction, deletes it.

The entry is also deleted on restore, when a newer Connect starts, and when Back
returns to the still-loaded page that started the attempt. An entry left behind
(the tab was closed, sign-in was abandoned, or the callback opened in another
tab) is unreadable ciphertext without that tab's key, and is removed on the next
Editor visit once it is older than the 10-minute pending lifetime. The sweep
runs only in browsers that have stored work before (a `localStorage` marker),
so it never creates the database. On a shared computer, a tab that the browser
reopens with its `sessionStorage` (for example "Reopen closed tab") still has
the key until the entry expires.

| Route | What is kept |
| --- | --- |
| `/3d-obj`, `/logo` (image mode), `/raster`, `/annotate` | the shared source image, including one loaded from a URL (Annotate markup and Raster edits are not kept) |
| `/pdf` | Combine / PDF-to-images documents, Images-to-PDF images, OCR and Compress inputs, and the active PDF task (page ranges, rotations and finishing are not kept) |
| `/bulk` | the batch with its folder paths (files picked without folder paths keep the **Selected Folder** label) |

When work cannot be kept (over 50 MB, WebCrypto or IndexedDB unavailable, or a
provider that cannot snapshot), an accessible dialog asks first: **Connecting
Genesis ID reloads this page. Files you added will need to be added again.**
with **Continue** / **Stay** (Stay has focus; Escape stays). When the files are
kept but the page has edits that live only in memory (Annotate markup, Raster
crop/rotation/adjustments, PDF page ranges, rotations, signature, stamp or page
numbers), the same dialog says **Your files will be restored, but unsaved edits
will be lost.**; Stay deletes the copy that was just stored. Nothing loaded
means no dialog. Return notices (cancelled, restore failed) are shown once and
cleared on the next re-render.

### Account card refresh

The widget accepts only the canonical `microcredit` projection and converts
`available` with the canonical `microcreditsPerSpark: 1_000_000` divisor before rendering.
Raw microcredit units are never displayed; whole or fractional Spark values may
appear as appropriate, or `Unlimited Sparks` for the dedicated Agent account.

The card rechecks canonical account access and balance whenever it opens and
when the tab regains focus or becomes visible. Concurrent refresh triggers share
one request sequence. Visible connected tabs also recheck at most 60 seconds
after the previous successful load, or sooner at the token refresh boundary;
hidden tabs defer network refresh until they resume. `access.recomputeAt` is a
past projection recomputation timestamp, not a future grant expiry deadline.
While rechecking, the card shows a neutral loading message instead of a stale
paid benefit or balance.

Only definitive failures remove the local connection: 401/403 from the account
endpoints, a well-formed account response with a suspended or mismatched-UID
account or an invalid balance projection, a missing refresh token, or one of
Firebase's documented credential errors from securetoken (`TOKEN_EXPIRED`,
`USER_DISABLED`, `USER_NOT_FOUND`, `INVALID_REFRESH_TOKEN`,
`MISSING_REFRESH_TOKEN`). Other securetoken errors (`INVALID_GRANT_TYPE`,
`PROJECT_NUMBER_MISMATCH`, API key or payload errors), a 200 whose body cannot
be read or is not JSON, network errors, the 15-second request timeout, and 5xx
responses keep the connection, show **Couldn't refresh account details.
Retrying…** instead of any tier or balance, and retry after 2 s, 4 s, 8 s and so
on, capped at the 60-second polling interval (hidden tabs wait for the resume
path). Public conversion remains available either way.
Session-generation and exact stored-session checks prevent late account or
token-refresh responses from resurrecting a disconnected or different account.
Keyboard focus stays on the corresponding refreshed account control, but is
never pulled back if the user has moved to a converter control.

### Session storage options

The connected session is deliberately per-tab `sessionStorage`: closing the tab
ends it, other tabs start disconnected, and nothing outlives the browsing
session. Moving it to `localStorage`, IndexedDB, or a cookie would share it
across tabs but widens exposure to persistence and to script running on this
origin. Changing the session storage scope is a separate security decision and
is not part of the sign-in recovery work above.

## Passwordless Agent testing

The central Agent credential exchange must allow app ID `genesis-editor`.
Trusted non-browser API runners may use Genesis ID's guarded `agent:access`
workflow to obtain a short-lived, app-bound ID token for direct API checks. The
token stays in process memory and must never be transplanted into the Editor or
another browser context.

Deployed visual browser QA must follow the deployed-browser PKCE sign-in
section (**배포 브라우저 PKCE 로그인**) in
`/Users/jongmac/Documents/WebTools/GenesisChat/docs/agent-testing-access.md`.
Start **Connect Genesis ID** in an isolated browser so that tab owns the random
state and PKCE verifier. A trusted non-browser runner requests the one-time
Agent browser code from the public authorization fields, and the same browser
then completes the exact `/auth/callback/`. Disable HAR, trace, screenshots,
and console or network-body capture until the callback query has been removed.

Do not inject an ID token, Firebase custom token, cookie, `sessionStorage`,
`localStorage`, or IndexedDB value, and do not call
`window.GenesisId.useManagedIdToken(...)` in a deployed browser. That method is
retained only as an internal local-test hook for synthetic tokens; it is not a
production access or visual-QA procedure.

Use **Disconnect this device** at the end of the test and destroy the isolated
browser profile. The Editor's conversion code does not consume Sparks and
remains independent of any Genesis ID session.

## Deployment verification

Render deploys the repository as the `genesis-image-converter` static service:

```text
buildCommand: npm ci --omit=dev && npm run build
staticPublishPath: .
rewrite /auth/callback and /auth/callback/ -> /auth/callback/index.html
```

The explicit Blueprint rewrites make the exact callback independent of CDN
directory-index behavior. Render serves an existing static file before broader
fallback rules, so these narrow rules do not affect converter entrypoints.

`render.yaml` also declares redirects from `/svg` and `/converter.html` to
`/3d-obj`. As observed on 2026-12-21, live hosting answers `/svg` and
`/converter.html` with HTTP 200 instead of those redirects. `render.yaml` was
not changed; check the live service's route configuration before relying on
the redirects.

Before promoting a commit, run `npm test`, `npm run build`, and
`npm run check:cache`. Verify `/`, one converter route, and
`/auth/callback/` on desktop and mobile. A real SSO canary must confirm that the
callback returns to the originating Editor route, displays only Sparks, and
that local disconnect leaves all converter actions enabled. Also cancel once in
the portal and confirm the Editor returns to the same route with
"Sign-in was cancelled." and the loaded file still present.
