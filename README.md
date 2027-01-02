# iris-clients

Browser-first Iris messaging client — COD-517 pilot.

Expo 58 / expo-router 58 / react-native-web. Displays authenticated threads from an Iris instance, opens a thread to read its messages (IRISC-14) and sends text messages from the thread view (IRISC-9). Live updates and contacts remain separate tickets.

## What this is

A threads list plus thread view that:
- Talks to Iris only through the tailnet gateway: same origin `/api` on web, the configured gateway URL on native
- Holds no Iris token anywhere in the client — the gateway adds the server-side bearer
- Lists threads with provider, title, unread count, and date
- Paginates via explicit Load More (cursor-based, tie-safe)
- Opens a thread from a pressable row at `/threads/[id]` and shows its messages oldest-to-newest
- Loads earlier messages through Iris's exclusive `before` timestamp cursor, preserving the visible window on failure
- Sends text messages from the thread view's compose box (sending progress, success append, failure keeps the typed text for retry; text only, no attachments)
- Surfaces loading / empty / error / retry states on both screens
- On 403 (gateway refuses the device): explains the tailnet-account mismatch and offers Retry
- On 401 (gateway cannot reach Iris): shows a generic "Iris rejected the gateway" error

## Prerequisites

- Node 24+ (hosted verification uses Node 26)
- npm 11+
- `npx expo install --check` must exit 0 before any PR

## Setup

```sh
npm ci
npx expo install --check   # must show "Dependencies are up to date"
```

## Development

```sh
npm run web               # Expo dev server (Metro)
```

## Production / CI

```sh
npm run build:web          # static export -> dist/
npm run typecheck          # tsc --noEmit (zero errors required)
npm test                   # jest unit tests
npx playwright install chromium
npm run test:browser
```

## Tailnet gateway (IRISC-16)

`gateway/` serves this static export and proxies Iris API calls with the bearer token added server-side, so the browser and the future Android app never hold an Iris token. It is intended to run behind `tailscale serve`, which injects `Tailscale-User-Login`: requests without that header, or with a login outside the allowlist, receive 403 before anything reaches Iris. `/health` stays open for checks.

Environment variables:

- `IRIS_BASE_URL` — Iris base URL the gateway forwards to (required).
- `IRIS_API_TOKEN` — Iris bearer token, held only in the gateway process (required).
- `GATEWAY_ALLOWED_LOGINS` — comma-separated Tailscale logins allowed through (required).
- `PORT` — listen port, default `8080`.
- `STATIC_DIR` — exported web root, default `dist` (the image sets `/app/dist`).

Build and run the container:

```sh
docker build -f gateway/Dockerfile -t iris-gateway .
docker run --rm -p 127.0.0.1:8080:8080 \
  -e IRIS_BASE_URL=https://iris.example.ts.net \
  -e IRIS_API_TOKEN=... \
  -e GATEWAY_ALLOWED_LOGINS=you@example.com \
  iris-gateway
```

Then expose it only through `tailscale serve` (do not publish a public port). Deployment on the tailnet is tracked separately as INFRA-34; this component does not provision the token, restart Iris, or publish anything.

Integration tests: `node --test gateway/test` runs the gateway against a stub Iris without Docker. `docker compose -f gateway/docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from test` runs the same assertions against the built image; CI runs it on every PR.

## Gateway URL configuration

- **Web:** no configuration. The bundle is served by the gateway, so the client always calls `location.origin + "/api"`.
- **Native (IRISC-17):** the gateway base URL comes from build-time config — `EXPO_PUBLIC_GATEWAY_URL` or `expo.extra.gatewayUrl` in `app.json` — and can be changed from the in-app settings screen. The chosen URL is validated and stored on the device. No token is entered, stored or sent.

The native settings screen is therefore the only configuration surface: gateway URL only. The web build exposes no configuration or credential UI at all.

## Android APK (GitHub Actions)

The Android app is built in GitHub Actions and installed by hand; there is no
EAS or app-store path. `.github/workflows/android.yml` runs on every push to
`main`, on `v*` tags and on manual dispatch. It generates the native project at
build time (`npx expo prebuild --platform android`; `android/` is not
committed), builds a signed release APK with Gradle, uploads it as the
`iris-clients-release-apk` workflow artifact, and — on a `v*` tag — attaches it
to that GitHub release. `versionCode` is the workflow run number, so each build
is installable over the previous one. Package name `com.techgodhq.iris`, app
name "Iris".

Build inputs (repository settings, never committed):

- Secrets `ANDROID_KEYSTORE_BASE64` (base64 of the PKCS12 keystore),
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.
  The workflow fails with a named error when any is missing rather than
  uploading a debug-signed APK.
- Optional repository variable `IRIS_GATEWAY_URL`, passed as
  `EXPO_PUBLIC_GATEWAY_URL` (the IRISC-17 build-time gateway URL). When empty,
  the app starts on its gateway settings screen.

Install on Android: download the APK from the workflow run (or the release
asset), allow your browser/file manager to install apps from this source
(Settings → Apps → Special access → Install unknown apps), then open the APK.
Updates install over the existing app only when they are signed with the same
release key; the app's stored settings (the gateway URL, held in AsyncStorage)
survive an update. A build signed with a different key must be uninstalled
first, which clears the stored settings.

Manual check after installing: launch the app, confirm or enter the tailnet
gateway URL on the settings screen, and confirm the threads list loads from the
gateway. Browser fixture acceptance remains the Playwright suite; it does not
prove native packaging, production auth or deployment.

## Endpoint URL policy

| Scheme | Host | Allowed? |
|--------|------|----------|
| https:// | any | Yes |
| http:// | localhost, 127.0.0.1, ::1 | Yes (loopback) |
| http:// | 100.64.0.0–100.127.255.255 | Yes (Tailscale CGNAT) |
| http:// | *.ts.net | Yes (Tailscale MagicDNS) |
| http:// | *.local, *.internal, other | **Rejected** |
| ftp://, ws://, etc. | any | **Rejected** |

Rationale: `.local` and `.internal` are not proof of a real tailnet. Only actual Tailscale 100.64/10 IPs and `*.ts.net` MagicDNS names are trusted for unencrypted HTTP. All other non-loopback hosts require HTTPS.

## No client-held token

- The browser and native app never receive, store or send an Iris token.
- The generated SDK client is constructed with `{ baseUrl }` only; no `token` option and no `Authorization` header.
- The gateway holds `IRIS_API_TOKEN` server-side and strips any client `Authorization` header before proxying.
- Browser tests assert that `/api` requests carry no `Authorization` header and that no token value appears in storage or URLs.

## CORS for local development

The exported client calls same-origin `/api`, so no cross-origin request (and no CORS preflight) is involved. `npm run test:browser` runs the exported bundle against a loopback gateway-shaped fixture (`tests/browser/gateway-fixture.js`) that serves the static files and answers `/api` on the same origin.

## SDK

`@techgod/iris-client@0.5.1` — npm registry, integrity verified in package-lock.json.

Thread fields used: `id` (UUID, mandatory), `source` (mandatory), `last_message_at` (RFC-3339, mandatory), `provider_instance` (optional), `title` (optional), `unread_count` (optional).

Pagination cursor format: `last_message_at|source|id` (tie-safe per API contract).

Message fields used: `id` and `thread_id` (UUID, mandatory), `source` (mandatory), `sender.id` (mandatory contact), `body` (mandatory string), `timestamp` (RFC-3339, mandatory), `sender.display_name` / `sender.source_id` (optional), `is_outbound` and `kind` (optional). Earlier pages use `before` (exclusive RFC-3339 timestamp); Iris has no message cursor.

## Audit blockers and acceptance boundary

At the glob/minimatch Shape C remediation head (2027-01-01), the measured `npm audit --package-lock-only --omit=dev` result is **0 findings**; the full audit including dev measures **10 findings: 1 moderate, 9 high, 0 critical**, none for `minimatch` or `glob`. The four minimatch advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-p9q2-3w37-w9wr, GHSA-69rp-mmxg-f33g) and the four glob advisories (GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3) recorded in the IRISC-43 findings are cleared at the resolved `minimatch` 11.0.33 / `glob` 15.0.20. The pre-change head at `5e4a3aa9` (after the ISSUE-48 11.0.25 move) measured 0 prod findings and 27 full findings with the 7.0.0–11.0.7 dev `minimatch` line still present. Counts are literal command output at this commit, not a promise they stay unchanged when advisory data updates.

On 2027-01-01 the two `minimatch` 11.x copies inside CVE-2026-162207's range were moved within range to `11.0.25` in `package-lock.json`: `node_modules/minimatch` `11.0.23` (prod, through the `@expo/fingerprint` `^11.0.19` override) and `node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch` `11.0.19` (dev), plus the shared `@isaacs/nonrecursive-glob-match` `1.1.11` → `1.1.14` required by `11.0.25`'s `^1.1.13` range. This clears GHSA-p9q2-3w37-w9wr / CVE-2026-162207 (affected `>= 11.0.0, < 11.0.25`) and drops GHSA-69rp-mmxg-f33g; `npm ls minimatch` resolves the two 11.x slots at `11.0.25` and no copy in `11.0.0–11.0.24`. `package.json` is unchanged; the 3.1.5 / 9.0.9 / 10.2.6 copies are untouched.

On 2027-01-01 the Shape C override set from the IRISC-43 findings was applied. `package.json` replaces the single `@expo/fingerprint` override with global `glob` `15.0.20`, global `minimatch` `^11.0.31` and `3.1.5` exceptions for `eslint` (`".": "^9.0.0"`), `eslint-plugin-import`, `eslint-plugin-react`, `serve-handler` and a `@react-native/jest-preset` subtree pin (`".": "0.88.2"`, `glob` `7.2.3`, `minimatch` `^3.0.4`). `package-lock.json` resolves one `glob` `15.0.20`, one `minimatch` `11.0.33` and the legacy `3.1.5` copies; the 9.0.9/10.2.6 minimatch copies and the glob-10 dependency trees are gone. `tests/unit/glob-minimatch.unit.test.ts` pins brace expansion, ignore handling, sync/async agreement, the minimatch matcher surface and test-exclude 7.0.2 / 6.0.0 behaviour on a synthetic fixture, because a green jest run alone previously masked glob silently matching nothing.

On 2026-12-31 the single `ua-parser-js` `1.0.41` copy (a `^1.0.35` transitive dependency of `fbjs` 3.0.5 via `react-native-web` 0.21.4) was moved within range to `1.0.42` in `package-lock.json`, clearing GHSA-xmcr-vgrj-vxj8 / CVE-2026-162117 (affected `>= 1.0.0, <= 1.0.41`, first patched `1.0.42`). `npm ls ua-parser-js` resolves one copy `1.0.42`; `package.json` is unchanged and no override was needed.

On 2026-12-29 the single `node-forge` `1.4.5` copy (a `^1.4.0` transitive dependency of both `@expo/cli` and `@expo/code-signing-certificates`) was moved within range to `1.5.0` in `package-lock.json`, clearing GHSA-9qhm-wq3j-j774 / CVE-2026-159117, GHSA-q5xr-2c22-5qfr / CVE-2026-161164, GHSA-j9p8-jr9h-jf4f / CVE-2026-159116, GHSA-v27q-xm59-5w47 / CVE-2026-159119, GHSA-8vcw-c7rf-mfwq / CVE-2026-159084, GHSA-4f24-j528-49r3 and GHSA-cr65-7wx4-q5vw (all resolved at `>= 1.5.0`). `npm ls node-forge` resolves one deduped `1.5.0`; at that change's measurement, `npm audit --package-lock-only --omit=dev` was **0 findings** and the full audit including dev measured **26 findings: 19 moderate, 7 high, 0 critical**, with no `node-forge` entry. The measured pre-change baseline at `363be181` was 1 high prod finding (`node-forge`) and 28 full findings.

The earlier IRISC-24 remediation removed the last advisory-affected `decode-uri-component` 0.2.2 copy inside the SDK 57 line by overriding it to `0.5.1` (resolved through `expo-router@57.0.32` -> `query-string@7.1.3`) and adding `patches/query-string+7.1.3.patch` for the CommonJS interop. expo-router 58 no longer depends on query-string: the patch file, the `postinstall` hook and the `patch-package` devDependency are retired, `npm ls decode-uri-component` is empty, and its override was removed. The `glob` `15.0.20` + `minimatch` `^11.0.31` override set with the named `3.1.5` exceptions keeps the legacy eslint / serve-handler / babel-jest-29 consumers on their declared 3.x API; one `minimatch` `11.0.33` and one `glob` `15.0.20` remain in the jest tree and no copy sits in an advisory range. An audit-clean dependency graph is **not** production security clearance. CI rejects any critical finding and reports the full audit; its green result is a functional gate, not a clean security audit. Do not blindly apply `npm audit fix --force`: the returned plan includes incompatible major downgrades.

Lockfile peer resolution is explicit in `.npmrc` (`legacy-peer-deps=true`) because the initial Expo/Jest peer graph needs it. `expo install --check` and actual browser export/test gates check compatibility; this workaround remains visible rather than a hidden install flag.

Fixture browser tests prove same-origin `/api` requests, the absence of a client bearer header, pagination, gateway error handling and the no-token UI against synthetic loopback HTTP. They do not prove a deployed Iris instance or a real `tailscale serve` identity injection. No production inbox was accessed and no token was used. Live integration and tailnet-only hosting remain separate acceptance gates. This PR is manual-review only and is not a deployment/release authorization.

## Agent context

`.creed/config/` is canonical; root `AGENTS.md` is generated with released Creed v0.4.1, agents target only. Install via `go install github.com/techgodhq/creed@v0.4.1`; run `creed validate && creed diff`.

## License

MIT — see LICENSE.
