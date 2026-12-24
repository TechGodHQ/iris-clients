# iris-clients

Browser-first Iris messaging client — COD-517 pilot.

Expo 57 / expo-router 57 / react-native-web. Displays authenticated threads from an Iris instance. Messages/send/contacts (COD-518) are deferred and not stubbed here.

## What this is

A read-only threads list that:
- Authenticates to any Iris instance with a bearer token (in-memory only)
- Lists threads with provider, title, unread count, and date
- Paginates via explicit Load More (cursor-based, tie-safe)
- Surfaces loading / empty / error / retry / logout states
- On 401: shows Reconnect prompt in addition to Retry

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

## Environment

The static client has no runtime env vars; the gateway above holds its own. The endpoint URL and bearer token are entered in the UI at runtime and held **only in module-level memory** for the tab lifetime. They are never written to localStorage, sessionStorage, cookies, or URL params.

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

## Auth token safety

- Token is stored in a module-level JS variable only
- Token is never logged, included in error messages, or appended to URLs
- Token is sent only in the `Authorization: Bearer <token>` request header
- On logout the variable is set to null; in-flight requests are discarded via generation counter

## CORS for local development

When using http://localhost:PORT as the endpoint, ensure your Iris instance has CORS headers permitting `http://localhost:8090` (or your static-serve port). For production use HTTPS with your domain.

## SDK

`@techgod/iris-client@0.4.0` — npm registry, integrity verified in package-lock.json.

Thread fields used: `id` (UUID, mandatory), `source` (mandatory), `last_message_at` (RFC-3339, mandatory), `provider_instance` (optional), `title` (optional), `unread_count` (optional).

Pagination cursor format: `last_message_at|source|id` (tie-safe per API contract).

## Audit blockers and acceptance boundary

After the IRISC-24 remediation, the measured `npm audit --package-lock-only --omit=dev` result at this change is **0 findings: 0 high, 0 moderate, 0 critical**. The pre-change lockfile at `455eafae` measured **3 high** (`expo-router`, `query-string`, `decode-uri-component`); after the earlier IRISC-21 scoped `@expo/fingerprint` `minimatch` override (resolved to `11.0.22`) the baseline was 3 high, and the pre-IRISC-21 lockfile measured 6 findings (3 high, 3 moderate). Counts are literal command output at this commit, not a promise they stay unchanged when advisory data updates.

The IRISC-24 fix stays inside the Expo SDK 57 line by removing the last advisory-affected `decode-uri-component` 0.2.2 copy: `package.json` overrides `decode-uri-component` to `0.5.1` (resolved once in the lockfile through `expo-router@57.0.32` -> `query-string@7.1.3`), and the new `patches/query-string+7.1.3.patch` adds the CommonJS interop that binds query-string's `require('decode-uri-component')` namespace to its ESM `.default` before the existing `decodeComponent(value)` call site. `scripts.postinstall = patch-package` applies the patch on every install, so a clean `npm ci` fails rather than silently reverting to the vulnerable `0.2.2` copy if the patch stops applying.

The patch is maintenance debt: it must be re-validated (and regenerated or retired) on every `expo-router` / `query-string` version change, and `package.json` now carries `patch-package` plus the `postinstall` hook for it. Expo SDK-line major upgrades (for example `expo-router` 58.1.2) remain out of scope for this remediation and need their own decision and ticket. An audit-clean dependency graph is **not** production security clearance. CI rejects any critical finding and reports the full audit; its green result is a functional gate, not a clean security audit. Do not blindly apply `npm audit fix --force`: the returned plan includes incompatible major downgrades.

Lockfile peer resolution is explicit in `.npmrc` (`legacy-peer-deps=true`) because the initial Expo/Jest peer graph needs it. `expo install --check` and actual browser export/test gates check compatibility; this workaround remains visible rather than a hidden install flag.

Fixture browser tests prove the generated SDK request, bearer header, pagination and UI handling against synthetic loopback HTTP. They do not prove a deployed Iris instance accepts browser origins or credentials. No production inbox was accessed. Live CORS/auth integration and tailnet-only hosting are separate acceptance gates. This PR is manual-review only and is not a deployment/release authorization.

## Agent context

`.creed/config/` is canonical; root `AGENTS.md` is generated with released Creed v0.4.1, agents target only. Install via `go install github.com/techgodhq/creed@v0.4.1`; run `creed validate && creed diff`.

## License

MIT — see LICENSE.
