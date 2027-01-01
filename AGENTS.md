# Iris Clients

Build an Iris-only browser-first Expo 58 / expo-router 58 / react-native-web client. Consume the generated npm @techgod/iris-client exactly 0.5.1; never generate a shadow API. The SDK declares its generated domain models; this consumer still refines records at the boundary.

The client is reached only over Shiv's tailnet through a small gateway that holds the Iris API token; being on the tailnet is the login. The messages view, sending a text message, live updates from Iris's event stream, contacts, and filtering the threads list by configured mailbox/source (with the open thread and its reply carrying that exact provider instance) are in scope. The client talks to Iris only through the gateway — same origin /api on web, the gateway URL on Android — and clients never hold an Iris token. The gateway folder and its container image are part of this repository. The Android APK build in GitHub Actions is in scope; iOS and EAS remain deferred.

Use synthetic loopback fixtures for acceptance; never read personal inboxes or send real personal messages. The Iris token stays server-side in the gateway — never in the browser bundle, the app, responses, logs or URLs. Reject endpoint credentials, query strings and fragments. HTTP is restricted to loopback or explicitly chosen Tailscale addresses; address spelling alone does not prove network membership. HTTPS is preferred.

Work in a ticket worktree, preserve signed commits, and use reviewed branches/PRs. Manual review is required; do not auto-merge, release, publish npm packages, restart production Iris or change backend authentication/deployment from this pilot.

---

# Development

Use Node 24 or newer supported Node LTS with npm. Install the lockfile with `npm ci`; no local-file dependency substitutions.

Run `npx expo install --check`, `npm run typecheck`, `npm test -- --ci --runInBand`, `npm run build:web`, then `npm run test:browser`. Browser tests exercise the exported static UI and real loopback HTTP fixture; they are not live production auth/CORS acceptance.

Agent context source is .creed/config/. Never hand-edit AGENTS.md. Install `github.com/techgodhq/creed@v0.4.1`, then run `creed validate`, `creed sync`, and `creed diff`. Only agents target is enabled. No context skills are emitted in this pilot.

Stage source paths explicitly; never add node_modules, dist, .expo, .creed/.outputs, test-results or playwright-report. Keep generated build outputs ignored. Validate the final committed tree and exact remote PR SHA.

The upstream dependency audit is an unresolved release/deployment blocker, not a claim of clean security. Do not use blind force downgrades to manufacture green audit results.
