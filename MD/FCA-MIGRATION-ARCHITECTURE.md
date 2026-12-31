# FCA and Messenger E2EE Migration Architecture

## Goals

- Replace `@neoaz07/nkxfca` with `@eryxenxdev/fca-v2` as the only classic FCA API and MQTT listener.
- Use the `main` branch of `Kunboruto20/messengerlibmob` for Messenger cookie/CAT session setup and the linked-device E2EE transport.
- Preserve ZAO's command, event, panel, tier-cookie, and watchdog contracts.
- Never run two FCA logins or two listeners for one selected account in a process.
- Do not advertise E2EE as available until the upstream Signal/session and receive path are implemented and live-tested.

## Implementation status

- FCA v2 is now the sole classic FCA dependency. Login is AppState-only and single-flight per process; the API adapter reads extension defaults from `api.ctx.defaultFuncs`.
- After FCA login, ZAO initializes one `MessengerClient` with the same cookies and memoizes its Messenger CAT/session login. It does not register a linked device or start a second transport while upstream Signal send/receive support is incomplete.
- Credential-based Facebook login and its UI/configuration paths have been removed. The Messenger session bootstrap is implemented; end-to-end encrypted messaging remains intentionally unavailable pending the release gate below.

## Upstream findings (2026-12-31)

- `@eryxenxdev/fca-v2@1.4.5` accepts appstate arrays or cookie headers, exposes the GoatBot-compatible methods/events, and provides `api.ctx.defaultFuncs` after login. It does not provide E2EE.
- `messengerlibmob` `main` was fetched at `adc3435cf6bdd094e25b52f702a334803d4186ae`. It accepts a logged-in cookie session, loads Messenger CAT data, and registers a linked E2EE device. Its README still lists live Signal session bootstrap/send/receive as incomplete. The current client emits raw frames, while send requires an externally established Signal session.
- `messengerlibmob` is not published to npm; consume the repository's `main` branch as a Git dependency and refresh the lockfile from that branch deliberately.
- The two libraries have separate protocol clients. They must share the same selected account's existing cookies; do not submit email/password to either client or invoke the FCA tier-selection flow twice. Messenger CAT/device setup is a cookie-session bootstrap, not a second credential login.

## Target architecture

```text
Main.js watchdog
  └─ one ZAO.js process per selected account/tier
       ├─ SessionCoordinator
       │    ├─ choose one AppState source (tier main, then its alt only on failure)
       │    ├─ FCA v2 login once; validate UID; save refreshed cookies
       │    └─ expose one API and one MQTT listener to ZAO
       ├─ ZAO API compatibility layer
       │    ├─ preserve event/message signatures used by commands and handlers
       │    ├─ wire existing extension API factories with api.ctx.defaultFuncs
       │    └─ central send pipeline and existing health/reconnect ownership
       └─ Messenger companion (separate client, same AppState cookies)
            ├─ one MessengerClient per process/account; login once
            ├─ register/reuse one persisted device and connect only after E2EE gate passes
            └─ E2EE send/receive is disabled until Signal session bootstrap,
               frame decoding, durable state, and live round-trip tests pass
```

## Login-once and lifecycle invariants

1. `Main.js` owns process creation; it must not start a second process for the same tier/session.
2. The coordinator chooses a single cookie source and calls FCA v2 once. It only advances to the same tier's alternate cookie file after a definitive failure; it never falls through to credential login.
3. No legacy `nkxfca` login helper, pre-login monkey patch, built-in anti-suspension singleton, or second `listenMqtt` invocation remains.
4. The Messenger companion is constructed once after FCA login, receives `api.getAppState()`, and memoizes its `login()` promise. Call `registerDevice()` only after that session is ready; since a session exists, its implicit login path must not run. Persist the device identity and reuse it on process restart.
5. Only ZAO's listener coordinator owns standard MQTT reconnects (`autoReconnect` is disabled in FCA v2 options). The companion must not start a second classic listener. Its separate Noise/E2EE transport is started only when the capability gate is enabled.
6. Relogin stops both transports, clears their references, then requests one controlled process restart. Retries are serialized and single-flight.

## Adapter and compatibility boundary

- Replace the package import behind `ZAO-ENGINE/fcaClient.js`; leave application modules importing the stable local adapter.
- Keep `Emalogin` responsible for tier selection, cookie parsing, persistence, and account metadata, but make its calls AppState-only.
- Use `api.ctx.defaultFuncs` (the v2 shape) when wiring existing extension factories. Avoid package-private imports and monkey patches.
- Retain only compatibility shims that are actually missing from v2. Validate required API methods at startup and fail with a clear error instead of silently skipping integrations.
- Verify `listenMqtt`, send, thread/user APIs, cookie refresh, stop-listening, reaction, reply, and event mapping before removing old-client code.
- Remove obsolete nkxfca patcher, anti-suspension internals, and cache adapters only after references are migrated. Keep ZAO's own independent send pacing, session guard, and watchdog unless separately proven incompatible.

## E2EE boundary and release gate

The Messenger companion owns its own CAT, linked-device identity, Noise transport, and Signal sessions. It is not an API replacement for FCA commands. Store its device/session material separately from FCA cookies with restrictive local file permissions; never log cookies, CATs, private keys, or ciphertext payloads.

Do not enable automatic encryption or route ordinary FCA sends through Messenger E2EE. The inspected `main` source has no complete recipient-prekey/session bootstrap or decoded inbound message pipeline, so doing so would risk losing or falsely claiming to protect messages. Before enabling E2EE, require:

- upstream-supported Signal session creation with a real recipient;
- incoming frame decoding/decryption and event mapping;
- device and ratchet persistence/recovery tests;
- a live-account send/receive round trip, including reconnect and duplicate-delivery checks;
- explicit per-thread opt-in and a clear plaintext fallback policy.

Until those conditions pass, the companion can be integrated behind a disabled feature flag for session/device groundwork, but its UI and logs must say E2EE is unavailable rather than initialized.

## Migration and verification sequence

1. Add this architecture note and record the exact Messenger `main` revision.
2. Replace the FCA dependency and login adapter; preserve AppState tier behavior and guarantee one API/listener per process.
3. Run dependency audit, syntax checks, method-contract checks, and focused tests for login single-flight, cookie persistence, event normalization, and listener shutdown.
4. Integrate the Messenger companion using the same cookie source; test CAT session login once. Defer linked-device registration and transport until upstream Signal support and the E2EE release gate pass.
5. Remove obsolete nkxfca-only modules and references; run the app's available tests and verify startup does not initialize a duplicate listener.
6. Enable E2EE only after the upstream implementation satisfies the release gate above with live validation.
