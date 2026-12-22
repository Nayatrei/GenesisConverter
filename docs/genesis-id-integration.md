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
  returning page (which also names that page). It is never written to
  IndexedDB, `localStorage`, URLs or another origin.
- Files are encrypted one at a time. For a 50 MB batch, expect roughly
  100-150 MB of extra memory while Connect runs: the ciphertext collected so
  far, one plaintext copy of the file being encrypted, and the structured-clone
  copy IndexedDB makes during the write. Restoring holds the ciphertext and the
  decrypted files (about 2x the batch) until the tool takes them.

After a completed or cancelled sign-in the returning page reads and deletes the
entry in one transaction, decrypts it, and feeds the files back through the
tool's normal input path. Back from the portal restores the same entry when the
page reloads instead of coming from the back/forward cache. Tool settings are
not restored. The entry's 10-minute lifetime starts when the pending
transaction is written (after any confirm dialog), so the two expire together.

After a failed exchange (invalid or expired code, network or 5xx) with a
matching, fresh transaction the entry is kept: **Back to Genesis Editor**
restores the files, and **Try again** carries the same entry into the new
attempt (its lifetime restarts). If the carried entry has expired or was
swept, the page does not start the new attempt; it shows **Files you added
could not be restored. Please add them again.** and leaves Connect enabled. A
mismatched or missing state, or an expired transaction, deletes the entry.

The restore signal is used only on the page it names. Any other page (for
example `/` after the error page was reloaded and lost its pending
transaction) deletes the entry without decrypting it. A page restored from the
back/forward cache consumes a leftover signal or its own pending entry: if the
page already holds work, the stored copy is deleted; if it does not (for
example Back from the portal after **Try again**, where the files were carried
but never shown), the files are restored. A newer Connect deletes the previous
attempt's entry, checking that the pending transaction still names the same
entry before clearing it.

#### What the encryption does and does not protect

Entries are swept only by the Editor itself: an entry left behind (the tab was
closed, sign-in was abandoned, the callback opened in another tab) is removed
on the next Editor visit in this browser once it is older than 10 minutes, and
never if there is no further visit. The sweep runs only in browsers that have
stored work before (a `localStorage` marker), so it never creates the database.

Leaving the tab does not reliably erase the key. Browsers persist
`sessionStorage` to disk for session restore: Chromium keeps closed tabs'
session storage so "Reopen closed tab" can bring it back, and Firefox's
session-restore file keeps closed tabs' storage across restarts. The key can
therefore sit in the browser profile next to the ciphertext until both are
gone. Within the 10-minute lifetime, a reopened tab can restore the files
through the Editor; after that the Editor refuses them, but someone who can
read the browser profile directly could still decrypt an entry that has not
been swept yet. The encryption protects against reading IndexedDB on its own
(other tabs, storage inspection, a profile copy without session data); it is
not protection against access to the whole profile on a shared computer.

The file lifetime is deliberately the same as the pending transaction's. A
shorter one would not shorten the on-disk window, which ends at the next
sweep, not at expiry; it would only make files disappear for users who take
longer at the portal (account creation with email verification) while their
sign-in still succeeds.

| Route | What is kept |
| --- | --- |
| `/3d-obj`, `/logo` (image mode), `/raster`, `/annotate` | the shared source image, including one loaded from a URL (Annotate markup, Raster edits and layer merges are not kept) |
| `/pdf` | Combine / PDF-to-images documents, Images-to-PDF images, OCR and Compress inputs, and the active PDF task (page ranges, rotations, OCR text and finishing are not kept) |
| `/bulk` | the batch with its folder paths (files picked without folder paths keep the **Selected Folder** label; the shared transform and adjustments are not kept) |

When work cannot be kept (over 50 MB, WebCrypto or IndexedDB unavailable, or a
provider that cannot snapshot), an accessible dialog asks first: **Connecting
Genesis ID reloads this page. Files you added will need to be added again.**
with **Continue** / **Stay** (Stay has focus; Escape stays). When the files are
kept but the page has edits that live only in memory, the same dialog says **Your files will be restored, but unsaved edits
will be lost.**; Stay deletes the copy that was just stored. Edits that count:
Annotate markup not yet downloaded, Raster and Bulk rotation/flip/adjustments
(and Raster crop), SVG/3D and Logo layer merges and hidden 3D layers, PDF
output pages that differ from all pages in order, page rotations,
Images-to-PDF rotations, an OCR result, and a signature, stamp or page
numbers. Tool settings (sliders, formats, sizes) and layer selections do not
ask. Nothing loaded means no dialog. Return notices (cancelled, restore failed) are shown once and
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
responses keep the connection for a while. Retrying is bounded: three
consecutive 4xx failures (other than 408/429), or failures that have lasted
30 minutes over at least five attempts while the ID token is expired, end the
connection with **Your connection expired. Please connect again.** Until then
they keep the connection, show **Couldn't refresh account details.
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
