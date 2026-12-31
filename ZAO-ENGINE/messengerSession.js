"use strict";

const { loadLibrary } = require("./messenger/library");
const { deviceStore, validateDevice } = require("./messenger/deviceStore");
const { cookiesToString, parseCookieInput } = require("./fca");

function accountCookies(api) {
  const uid = String(api.getCurrentUserID());
  const state = api.getAppState();
  const cookies = Array.isArray(state) ? state : parseCookieInput(state);
  const values = cookies.filter(c => (c.key || c.name) === "c_user");
  if (!/^[1-9]\d*$/.test(uid) || !values.length ||
      values.some(c => String(c.value) !== uid) ||
      !cookies.some(c => (c.key || c.name) === "xs" && c.value) ||
      cookies.some(c => /[;\r\n]/.test(String(c.value)) || !/^[\w.-]+$/.test(c.key || c.name || ""))) {
    throw new Error("Messenger requires matching FCA AppState cookies");
  }
  return { uid, cookies: cookiesToString(cookies) };
}

// Some socket errors emit 'close' without settling connect(). Always release
// the pending operation on shutdown, timeout, or the first disconnect.
async function bounded(operation, signal, ms) {
  signal.throwIfAborted();
  let timer, stop;
  const interrupted = new Promise((_, reject) => {
    stop = () => reject(new Error("Companion stopped or timed out"));
    timer = setTimeout(stop, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([interrupted, operation()]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

function createMessengerSession({
  load = loadLibrary, dir, timeoutMs = 30000, retryMs = 5000, enabled = process.env.ZAO_E2EE !== "0",
  log = message => console.info("[Messenger] " + message)
} = {}) {
  let active;
  let state = "idle";
  let lastError = null;
  let received = 0, submitted = 0, frames = 0;

  function getStatus() {
    return {
      state, lastError, received, submitted, frames,
      transportConnected: state === "connected",
      // A Noise handshake alone says nothing about recipient Signal sessions.
      e2eeReady: state === "connected" && active?.client?.e2eeReady === true
    };
  }

  function detach(run) {
    const client = run.client;
    run.client = null;
    clearTimeout(run.refresh);
    run.controller?.abort();
    if (client) {
      client.off?.("message", run.message);
      client.off?.("frame", run.frame);
      client.off?.("close", run.disconnect);
      // Absorb late socket errors without retaining the whole active run.
      client.off?.("error", run.disconnect);
      client.on?.("error", () => {});
      try { Promise.resolve(client.close()).catch(() => {}); } catch {}
    }
  }

  function close() {
    const run = active;
    active = null;
    state = "closed";
    if (!run) return;
    clearTimeout(run.retry);
    detach(run);
  }

  function scheduleReconnect(run) {
    if (active !== run || run.retry) return;
    detach(run);
    state = "reconnecting";
    lastError = "transport";
    const delay = Math.min(300000, retryMs * 2 ** Math.min(run.failures++, 6));
    log("Transport interrupted. Retrying with the existing session.");
    run.retry = setTimeout(() => {
      run.retry = null;
      if (active === run) run.flight = connect(run);
    }, delay);
    run.retry.unref?.();
  }

  function scheduleRefresh(run, client) {
    clearTimeout(run.refresh);
    if (typeof client.refreshCAT !== "function") return;
    const expires = Number(run.session.catExpiration);
    if (!Number.isFinite(expires) || expires <= 0) return;
    const delay = expires * 1000 - Date.now() - 60000;
    run.refresh = setTimeout(async () => {
      if (run.client !== client) return;
      try {
        await bounded(() => client.refreshCAT(), run.controller.signal, timeoutMs);
        if (run.client === client) scheduleRefresh(run, client);
      } catch {
        if (run.client === client) scheduleReconnect(run);
      }
    }, Math.min(2147483647, Math.max(60000, delay)));
    run.refresh.unref?.();
  }

  async function connect(run) {
    const controller = run.controller = new AbortController();
    const { signal } = controller;
    const wait = fn => bounded(fn, signal, timeoutMs);
    try {
      if (!run.lib) {
        state = "loading";
        run.lib = await bounded(load, signal, Math.max(timeoutMs, 60000));
        signal.throwIfAborted();
        run.engine = run.lib.createWhalibmobEngine();
        state = "device";
        run.store = deviceStore(run.uid, dir);
        run.device = run.store.load(run.lib);
      }
      // A replacement transport gets a fresh emitter, the SAME engine,
      // registered device and CAT session. Late events cannot enter ZAO.
      const client = run.client = new run.lib.MessengerClient({
        cookies: run.cookies, device: run.device || undefined, engine: run.engine
      });
      const current = () => active === run && run.client === client;
      run.disconnect = () => {
        if (!current()) return;
        if (state === "connected") scheduleReconnect(run);
        else controller.abort();
      };
      run.frame = () => {
        // A raw frame is never a command, even when it looks like text.
        if (current()) frames++;
      };
      const opening = [];
      run.message = payload => {
        if (!current() || signal.aborted) return;
        if (state === "connecting" && opening.length < 64) opening.push(payload);
        if (state !== "connected") return;
        try {
          if (run.onMessage(payload) === true) received++;
        } catch { lastError = "dispatch"; }
      };
      client.on("error", run.disconnect);
      client.on("close", run.disconnect);
      client.on("frame", run.frame);
      client.on("message", run.message);

      if (!run.session) {
        state = "session";
        const session = await wait(() => client.login());
        signal.throwIfAborted();
        if (!session?.cat || String(session.fbid) !== run.uid) throw new Error("Session mismatch");
        run.session = session;
      }
      client.session = run.session;
      if (run.session.catExpiration > 0 && run.session.catExpiration * 1000 <= Date.now()) {
        state = run.device ? "connecting" : "session";
        await wait(() => client.refreshCAT());
        signal.throwIfAborted();
      }
      if (!run.device) {
        state = "registration";
        await wait(() => client.registerDevice());
        signal.throwIfAborted();
        validateDevice(client.device, run.uid);
        state = "device";
        run.store.save(client);
        run.device = client.device;
      }
      validateDevice(client.device, run.uid);
      state = "connecting";
      await wait(() => client.connect());
      signal.throwIfAborted();
      state = "connected";
      lastError = null;
      run.failures = 0;
      scheduleRefresh(run, client);
      log("Linked device connected. Encrypted message exchange is unverified.");
      for (const payload of opening.splice(0)) run.message(payload);
    } catch {
      if (active !== run) return getStatus();
      if (state === "connecting") {
        scheduleReconnect(run);
      } else {
        lastError = state;
        state = "unavailable";
        detach(run);
        log("Companion unavailable during " + lastError + ". FCA stays online.");
      }
    }
    return getStatus();
  }

  function initialize(api, onMessage) {
    if (active) {
      if (api !== active.api) return Promise.reject(new Error("Close the active companion first"));
      return active.retry ? Promise.resolve(getStatus()) : active.flight;
    }
    if (!enabled) {
      state = "disabled";
      return Promise.resolve(getStatus());
    }
    let account;
    try { account = accountCookies(api); }
    catch {
      state = "unavailable";
      lastError = "account";
      return Promise.reject(new Error("Invalid Messenger account cookies"));
    }
    received = submitted = frames = 0;
    lastError = null;
    const run = active = { ...account, api, onMessage, failures: 0 };
    run.flight = connect(run);
    return run.flight;
  }

  async function send(operation) {
    const run = active;
    const client = run?.client;
    if (!client || state !== "connected" || global.__draining) {
      throw new Error("Encrypted transport unavailable");
    }
    try {
      const result = await bounded(() => operation(client, run.lib), run.controller.signal, timeoutMs);
      if (result === false || result?.success === false || result?.error) throw new Error();
      submitted++;
      return result;
    } catch (err) {
      // Never forward remote errors, which may contain cookies or a response body.
      const reason = /established session|bootstrap the recipient|engine\.encrypt needs/i.test(err?.message)
        ? "recipient session unavailable" : "operation failed or unsupported";
      if (run === active) lastError = reason;
      throw new Error("Encrypted " + reason);
    }
  }

  return { initialize, close, getStatus, send };
}

module.exports = createMessengerSession();
module.exports.createMessengerSession = createMessengerSession;
