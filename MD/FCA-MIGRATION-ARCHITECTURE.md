# FCA and the Messenger linked device

ZAO uses `@eryxenxdev/fca-v2` for the Facebook account, ordinary messages and
one classic MQTT listener. `messengerlibmob` runs as a companion for that
account. A working classic bot stays available even if the companion fails.

**Current limit.** The lockfile resolves `Kunboruto20/messengerlibmob` to
`adc3435cf6bdd094e25b52f702a334803d4186ae`. That client emits raw frames,
and its encryption engine requires an established recipient session. The
revision does not establish those sessions or emit decoded incoming messages.
A successful transport connection alone does not establish live E2EE.

## Deployment

The companion starts automatically. On first use it attempts to register a
linked device for the account. Use one running instance per Facebook UID.
Keep the device directory on a private persistent volume across redeploys.
Never commit, serve, log or share its contents.

| Environment variable | Default | Effect |
| --- | --- | --- |
| `ZAO_E2EE` | enabled | Set to `0` to skip Messenger bootstrap and device registration. Explicit encrypted routes will reject sends. |
| `ZAO_MESSENGER_DIR` | `data/messenger` | Directory for one private device JSON file per UID. Set this to a persistent path on ephemeral hosts. |
| `ZAO_MESSENGER_TRACK_MAIN` | off | Set to `1` to resolve the upstream main branch when a bot process starts. |
| `ZAO_E2EE_THREADS` | empty | Comma-separated numeric DM IDs or Messenger addresses to require encryption for ordinary sends to those destinations. |

The Git dependency in package.json points to main, but restarting Node does
not update a locked installation. Tracking main opts into executing new
third-party JavaScript with the bot's privileges and account access. Enable
it only if you trust the upstream and its dependencies. The updater resolves
a commit, uses npm with lifecycle scripts disabled in an isolated staging
directory, and caches each revision under `node_modules/.cache/zao-messenger`.
It leaves the project manifest, lockfile and installed dependency alone.
Network, install and export-check failures fall back to the installed copy.
The export check cannot guarantee future event or session compatibility.
To roll back, unset the tracking flag and restart. No live client is hot-swapped.

## Lifecycle

1. The launcher selects workers. A dedicated Tier 2 worker does not write
   the primary tier marker, and the primary worker skips a dedicated Tier 2
   during startup and recovery. Keep separate UIDs in different active tiers.
2. `Emalogin` selects AppState and performs FCA login. The existing listener
   coordinator owns classic MQTT and its restarts.
3. `ZAO.js` installs the encrypted route inside the normal send pipeline.
   After command handlers and MQTT are attached, the companion reads the
   same API's current AppState. Concurrent starts share a promise.
   `MessengerClient.login()` fetches Messenger's crypto auth token (CAT)
   with those cookies. It never performs another FCA login or starts
   `MqttLane`. The cookie UID, FCA UID and Messenger session must agree.
4. `messengerSession.js` supplies `createWhalibmobEngine()` and restores
   saved key buffers through `device.fromJSON()`. Only a missing identity
   triggers registration. The device file is written atomically with mode
   0600 on POSIX. Corrupt or mismatched records stop the companion. They
   are not silently overwritten. Device persistence covers the upstream
   `saveDevice()` format, which currently omits Signal ratchet state.
5. Only the encrypted transport reconnects on socket failure. It uses the
   same engine, CAT session and device, with increasing delays and bounded
   operations. CAT refresh uses the companion's existing session.
   Shutdown or a successful account switch disconnects the companion,
   cancels retries and ignores events from old clients.

## Routing contract

Decoded `message` events enter the same listener and permission checks as
FCA. Raw `frame` events only increment a counter. The adapter accepts
numeric IDs, Messenger JIDs and common message/key objects, drops self
echoes and de-duplicates recent IDs across both transports. It keeps numeric
FCA thread and sender IDs and marks encrypted messages with `e2ee` and
`chatJid`. Encrypted message IDs are opaque handles. Keep the entire handle
for reactions, queued callbacks and replies.

Normal command replies inherit the encrypted destination across asynchronous
work. For explicit sends, use one of these forms.

```js
await api.sendE2EEMessage("hello", peerID);
await api.sendMessage("hello", peerID + "@msgr");
await api.sendMessage({ body: "hello", e2ee: true }, peerID);
```

Ordinary numeric sends outside an encrypted event still use FCA unless
configured in `ZAO_E2EE_THREADS`. Encrypted operations never fall back to
classic sends. Missing recipient sessions, unsupported media uploads, edits
and unsends fail explicitly. Text, mentions, reactions and already prepared
media descriptors use the upstream public methods. Reply metadata is passed
through, but this version does not encode quotes. A returned write is not a
delivery receipt. Missing message IDs remain null.

## Verification

Run `npm test` for offline lifecycle, routing, updater and failure tests.
In the panel open **الحماية → تشفير ماسنجر (E2EE)**. The authenticated
`/api/protection/status` response also includes `messenger`.
`transportConnected` means the socket handshake succeeded. `frames`
counts raw frames. `received` counts accepted decoded events. `submitted`
counts resolved writes. `e2eeReady` is true only if the connected client
explicitly reports readiness. It is never inferred from cookie login.

After an upstream update, check a consenting test conversation. Send a
unique command from the peer, verify a single encrypted reply on the
peer's device, then restart the bot and check that its linked device is
reused. Repeat after a socket reconnect. A live round trip still needs
verification even when the offline suite passes.
