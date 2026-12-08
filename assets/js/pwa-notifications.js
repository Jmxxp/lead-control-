(function exposePushNotifications(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LeadControlPushNotifications = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createPushNotificationsApi() {
  "use strict";

  const PUSH_STATES = Object.freeze({
    UNSUPPORTED: "unsupported",
    NEEDS_INSTALL: "needs-install",
    IDLE: "idle",
    LOADING: "loading",
    SUBSCRIBED: "subscribed",
    DENIED: "denied",
    ERROR: "error",
  });

  function isLoopbackHostname(hostname) {
    const normalized = String(hostname || "").trim().toLowerCase();
    return normalized === "localhost"
      || normalized === "127.0.0.1"
      || normalized === "[::1]"
      || normalized.endsWith(".localhost");
  }

  function isAppleMobile(navigatorObject) {
    const userAgent = String(navigatorObject?.userAgent || "");
    const platform = String(navigatorObject?.platform || "");
    return /iPad|iPhone|iPod/i.test(userAgent)
      || (platform === "MacIntel" && Number(navigatorObject?.maxTouchPoints || 0) > 1);
  }

  function isStandalone(windowObject, navigatorObject) {
    return navigatorObject?.standalone === true
      || windowObject?.matchMedia?.("(display-mode: standalone)")?.matches === true
      || windowObject?.matchMedia?.("(display-mode: fullscreen)")?.matches === true;
  }

  function inspectPushSupport(environment = {}) {
    const windowObject = environment.windowObject
      || (typeof window !== "undefined" ? window : null);
    const navigatorObject = environment.navigatorObject
      || (typeof navigator !== "undefined" ? navigator : null);
    const notificationApi = environment.notificationApi
      || (typeof Notification !== "undefined" ? Notification : null);
    const locationObject = environment.locationObject || windowObject?.location || null;
    const secureContext = windowObject?.isSecureContext === true
      || isLoopbackHostname(locationObject?.hostname);
    const appleMobile = isAppleMobile(navigatorObject);
    const standalone = isStandalone(windowObject, navigatorObject);

    if (!secureContext) {
      return {
        supported: false,
        state: PUSH_STATES.UNSUPPORTED,
        reason: "As notificações exigem uma conexão HTTPS segura.",
        appleMobile,
        standalone,
      };
    }
    if (appleMobile && !standalone) {
      return {
        supported: false,
        state: PUSH_STATES.NEEDS_INSTALL,
        reason: "No iPhone ou iPad, adicione este app à Tela de Início antes de ativar notificações.",
        appleMobile,
        standalone,
      };
    }
    if (!navigatorObject?.serviceWorker || !notificationApi) {
      return {
        supported: false,
        state: PUSH_STATES.UNSUPPORTED,
        reason: "Este navegador não oferece notificações em segundo plano.",
        appleMobile,
        standalone,
      };
    }
    const hasPushManager = Boolean(windowObject?.PushManager)
      || (typeof PushManager !== "undefined");
    if (!hasPushManager) {
      return {
        supported: false,
        state: PUSH_STATES.UNSUPPORTED,
        reason: "O serviço de notificações deste navegador não está disponível.",
        appleMobile,
        standalone,
      };
    }

    return {
      supported: true,
      state: PUSH_STATES.IDLE,
      reason: "",
      appleMobile,
      standalone,
    };
  }

  function decodeBase64Url(value) {
    const normalized = String(value || "").trim().replace(/-/g, "+").replace(/_/g, "/");
    if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
      throw new Error("A chave pública de notificações é inválida.");
    }
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    let binary;
    if (typeof atob === "function") {
      binary = atob(padded);
    } else if (typeof Buffer !== "undefined") {
      binary = Buffer.from(padded, "base64").toString("binary");
    } else {
      throw new Error("Este navegador não consegue interpretar a chave de notificações.");
    }
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  function extractApplicationServerKey(response) {
    const value = typeof response === "string"
      ? response
      : response?.vapid_public_key
        || response?.public_key
        || response?.application_server_key
        || response?.applicationServerKey;
    const bytes = decodeBase64Url(value);
    if (bytes.length !== 65 || bytes[0] !== 4) {
      throw new Error("O servidor retornou uma chave pública de notificações inválida.");
    }
    return bytes;
  }

  function subscriptionToPayload(subscription) {
    const serialized = subscription?.toJSON?.() || {};
    const endpoint = String(serialized.endpoint || subscription?.endpoint || "").trim();
    const keys = serialized.keys || {};
    const p256dh = String(keys.p256dh || "").trim();
    const auth = String(keys.auth || "").trim();
    if (!endpoint.startsWith("https://") || !p256dh || !auth) {
      throw new Error("A assinatura de notificações retornada pelo navegador está incompleta.");
    }
    return {
      endpoint,
      expiration_time: serialized.expirationTime ?? subscription?.expirationTime ?? null,
      keys: { p256dh, auth },
      content_encoding: "aes128gcm",
    };
  }

  function collectDeviceMetadata(environment = {}) {
    const windowObject = environment.windowObject
      || (typeof window !== "undefined" ? window : null);
    const navigatorObject = environment.navigatorObject
      || (typeof navigator !== "undefined" ? navigator : null);
    let timezone = "";
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch {}
    return {
      user_agent: String(navigatorObject?.userAgent || "").slice(0, 512),
      language: String(navigatorObject?.language || "").slice(0, 32),
      timezone: timezone.slice(0, 120),
      platform: String(navigatorObject?.platform || "").slice(0, 80),
      display_mode: isStandalone(windowObject, navigatorObject) ? "standalone" : "browser",
    };
  }

  function createClient(options = {}) {
    const environment = options.environment || {};
    const windowObject = environment.windowObject || (typeof window !== "undefined" ? window : null);
    const navigatorObject = environment.navigatorObject || (typeof navigator !== "undefined" ? navigator : null);
    const documentObject = environment.documentObject || windowObject?.document || (typeof document !== "undefined" ? document : null);
    const notificationApi = environment.notificationApi || (typeof Notification !== "undefined" ? Notification : null);
    const cryptoObject = environment.cryptoObject || windowObject?.crypto || (typeof crypto !== "undefined" ? crypto : null);
    const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : () => {};
    const now = typeof options.now === "function" ? options.now : Date.now;
    const syncIntervalMs = Math.max(1000, Number(options.syncIntervalMs ?? 15 * 60 * 1000));
    const resumeCooldownMs = Math.max(0, Number(options.resumeCooldownMs ?? 60 * 1000));
    const serviceWorkerUrl = options.serviceWorkerUrl || "./service-worker.js";
    const serviceWorkerScope = options.serviceWorkerScope || "./";
    const preferenceStorageKey = "lead-control.push-intent.v1";
    let storage = options.storage || null;
    try { storage ||= windowObject?.localStorage || null; } catch {}
    const recoveryApi = typeof globalThis !== "undefined" && globalThis.LeadControlPushRecoveryStore
      || (typeof require === "function" ? require("./push-recovery-store.js") : null);
    let scopeUrl = serviceWorkerScope;
    try { scopeUrl = new URL(serviceWorkerScope, windowObject?.location?.href || `https://${windowObject?.location?.hostname || "localhost"}/`).href; } catch {}
    const recoveryStore = options.recoveryStore || recoveryApi?.createStore({ indexedDB: environment.indexedDBObject || windowObject?.indexedDB, scope: scopeUrl });
    const renewal = options.renewal && typeof options.renewal.url === "string" && typeof options.renewal.publicKey === "string" ? options.renewal : null;
    const memoryIntent = new Map();
    let registrationPromise = null;
    let publicKeyPromise = null;
    let publicKeyLoadedAt = 0;
    let activeSessionKey = "";
    let activeAccountId = "";
    let generation = 0;
    let lastSynchronizedIdentity = "";
    let lastSynchronizedAt = 0;
    let lastResumeAt = -Infinity;
    let refreshJob = null;
    let heartbeat = null;
    let destroyed = false;
    let permissionStatus = null;
    let state = { phase: PUSH_STATES.IDLE, permission: notificationApi?.permission || "default", subscribed: false,
      optedIn: null, busy: false, error: "", support: inspectPushSupport(environment) };

    function publish(patch = {}) {
      if (destroyed) return state;
      state = Object.freeze({ ...state, ...patch });
      onStateChange(state);
      return state;
    }
    const context = () => ({ sessionKey: activeSessionKey, accountId: activeAccountId, generation });
    const isCurrent = (expected) => !destroyed && expected.generation === generation
      && expected.sessionKey === activeSessionKey && expected.accountId === activeAccountId;
    function preferences() {
      try {
        const value = JSON.parse(storage?.getItem(preferenceStorageKey) || "{}");
        return { accounts: value.accounts && typeof value.accounts === "object" ? value.accounts : {}, deviceOptOut: value.deviceOptOut === true };
      } catch { return { accounts: {}, deviceOptOut: false }; }
    }
    function intent(expected = context()) {
      const saved = preferences();
      if (expected.accountId && typeof saved.accounts[expected.accountId] === "boolean") return saved.accounts[expected.accountId];
      if (memoryIntent.has(expected.sessionKey)) return memoryIntent.get(expected.sessionKey);
      return saved.deviceOptOut ? false : null;
    }
    async function setIntent(enabled, expected, preserveAccount = false) {
      if (!isCurrent(expected)) return;
      memoryIntent.set(expected.sessionKey, enabled);
      const saved = preferences();
      if (expected.accountId) saved.accounts[expected.accountId] = enabled;
      saved.deviceOptOut = !enabled;
      try { storage?.setItem(preferenceStorageKey, JSON.stringify(saved)); } catch {}
      if (recoveryStore) {
        const record = preserveAccount
          ? await recoveryStore.setAuthorizedIntent(expected.accountId)
          : await recoveryStore.setIntent(enabled, expected.accountId);
        if (preserveAccount && (record.enabled !== true || record.accountId !== expected.accountId)) throw new Error("As notificações deste aparelho foram alteradas em outra sessão. Toque em Ativar para confirmar.");
      }
    }
    async function ensureServiceWorker() {
      const support = inspectPushSupport(environment);
      if (!support.supported) throw new Error(support.reason);
      if (!registrationPromise) registrationPromise = navigatorObject.serviceWorker
        .register(serviceWorkerUrl, { scope: serviceWorkerScope, updateViaCache: "none" })
        .then(async (registered) => {
          const ready = navigatorObject.serviceWorker.ready;
          return ready && typeof ready.then === "function" ? ready : registered;
        }).catch((error) => { registrationPromise = null; throw error; });
      return registrationPromise;
    }
    async function loadPublicKey(force = false) {
      if (typeof options.getPublicKey !== "function") throw new Error("O servidor ainda não disponibilizou a chave de notificações.");
      if (publicKeyPromise && publicKeyLoadedAt && (force || now() - publicKeyLoadedAt >= syncIntervalMs)) publicKeyPromise = null;
      if (!publicKeyPromise) publicKeyPromise = Promise.resolve().then(() => options.getPublicKey()).then(extractApplicationServerKey)
        .then((key) => { publicKeyLoadedAt = now(); return key; }).catch((error) => { publicKeyPromise = null; publicKeyLoadedAt = 0; throw error; });
      return publicKeyPromise;
    }
    function differentApplicationKey(subscription, key) {
      const saved = subscription?.options?.applicationServerKey;
      if (!saved) return false;
      const bytes = saved instanceof ArrayBuffer ? new Uint8Array(saved)
        : ArrayBuffer.isView(saved) ? new Uint8Array(saved.buffer, saved.byteOffset, saved.byteLength) : null;
      return Boolean(bytes && (bytes.length !== key.length || bytes.some((value, index) => value !== key[index])));
    }
    async function discardCreatedSubscription(registration, subscription, expected) {
      if (isCurrent(expected)) return;
      const currentSubscription = await registration.pushManager.getSubscription();
      if (currentSubscription?.endpoint !== subscription.endpoint) return;
      const currentRecord = await recoveryStore?.get();
      const currentIntent = activeSessionKey ? intent(context()) : null;
      if (activeSessionKey && (currentIntent === true || currentRecord?.enabled === true && currentRecord.accountId === activeAccountId)) return;
      if (!activeSessionKey && currentRecord?.enabled === true && currentRecord.capability?.endpoint === subscription.endpoint) return;
      try { await subscription.unsubscribe(); } catch {}
    }
    async function removeLateRegistration(endpoint, expected) {
      if (activeSessionKey !== expected.sessionKey || activeAccountId !== expected.accountId || intent(expected) !== false) return;
      try { await options.unregisterSubscription?.(endpoint); } catch {}
    }
    async function repairSubscription(registration, subscription, key, expected) {
      const expiration = subscription?.expirationTime ?? subscription?.toJSON?.()?.expirationTime;
      const expired = expiration !== null && expiration !== undefined && Number(expiration) <= now();
      if (subscription && (expired || differentApplicationKey(subscription, key))) {
        if (!isCurrent(expected) || intent(expected) !== true) return null;
        const removed = await subscription.unsubscribe();
        if (removed === false) throw new Error("Não foi possível renovar a assinatura deste aparelho. Toque em Ativar para tentar novamente.");
        subscription = null;
      }
      if (!subscription) {
        if (!isCurrent(expected) || intent(expected) !== true) return null;
        if (notificationApi.permission !== "granted") throw new Error("Permita as notificações neste navegador antes de ativar novamente.");
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (!isCurrent(expected)) { await discardCreatedSubscription(registration, subscription, expected); return null; }
      }
      return subscription;
    }
    function newRenewalToken() {
      if (!cryptoObject?.getRandomValues) throw new Error("Este aparelho não disponibiliza a recuperação segura de notificações.");
      return Array.from(cryptoObject.getRandomValues(new Uint8Array(32)), (value) => value.toString(16).padStart(2, "0")).join("");
    }
    async function synchronizeSubscription(subscription, key, expected, force = false, registration = null, renewed = false, renewalToken = "") {
      if (!expected.sessionKey || !isCurrent(expected) || intent(expected) !== true || typeof options.registerSubscription !== "function") return false;
      const payload = subscriptionToPayload(subscription);
      const identity = JSON.stringify([expected.sessionKey, expected.accountId, payload]);
      if (!force && identity === lastSynchronizedIdentity && now() - lastSynchronizedAt < syncIntervalMs) return true;
      let token = "";
      if (renewal && recoveryStore) {
        const record = await recoveryStore.get();
        if (record.enabled !== true || record.accountId !== expected.accountId) throw new Error("As notificações deste aparelho foram alteradas em outra sessão. Toque em Ativar para confirmar.");
        token = renewalToken || (record.enabled === true && record.accountId === expected.accountId && record.capability?.renewalToken) || newRenewalToken();
        payload.renewal_token = token;
      }
      if (!isCurrent(expected) || intent(expected) !== true) return false;
      const receipt = await options.registerSubscription(payload, collectDeviceMetadata(environment));
      if (!isCurrent(expected) || intent(expected) !== true) { await removeLateRegistration(payload.endpoint, expected); return false; }
      if (recoveryStore) {
        const record = await recoveryStore.get();
        if (record.enabled !== true || record.accountId !== expected.accountId) throw new Error("As notificações deste aparelho foram alteradas em outra sessão. Toque em Ativar para confirmar.");
      }
      const result = Array.isArray(receipt) ? receipt[0] : receipt;
      if (result?.requires_resubscribe === true) {
        if (renewed || !registration) throw new Error("A assinatura deste aparelho expirou. Toque em Ativar para renovar as notificações.");
        const removed = await subscription.unsubscribe();
        if (removed === false) throw new Error("Não foi possível remover a assinatura expirada deste aparelho.");
        if (!isCurrent(expected) || intent(expected) !== true) return false;
        if (notificationApi.permission !== "granted") throw new Error("Permita as notificações neste navegador antes de ativar novamente.");
        const replacement = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (!isCurrent(expected) || intent(expected) !== true) { await discardCreatedSubscription(registration, replacement, expected); return false; }
        return synchronizeSubscription(replacement, key, expected, true, registration, true, token);
      }
      if (result === false || result?.success === false) throw new Error("O servidor não confirmou as notificações deste aparelho. Tente ativar novamente.");
      if (token && recoveryStore) {
        const subscriptionId = typeof result === "string" ? result : result?.subscription_id || result?.id;
        if (!subscriptionId) throw new Error("O servidor não confirmou a recuperação segura das notificações. Tente ativar novamente.");
        const saved = await recoveryStore.saveCapability({ subscriptionId, renewalToken: token, url: renewal.url, publicKey: renewal.publicKey,
          endpoint: payload.endpoint, applicationServerKey: Array.from(key) }, expected.accountId);
        if (saved.enabled !== true || saved.accountId !== expected.accountId || saved.capability?.renewalToken !== token) throw new Error("As notificações deste aparelho foram alteradas em outra sessão. Toque em Ativar para confirmar.");
      }
      if (!isCurrent(expected) || intent(expected) !== true) return false;
      lastSynchronizedIdentity = identity;
      lastSynchronizedAt = now();
      return true;
    }
    function friendlyError(error) {
      return error?.name === "NotAllowedError"
        ? "O navegador pede sua confirmação para renovar as notificações. Toque em Ativar neste aparelho."
        : error?.message || "Não foi possível sincronizar as notificações. A recuperação será tentada novamente ao retornar ao app.";
    }
    async function performRefresh(job) {
      const expected = job.context;
      const support = inspectPushSupport(environment);
      const permission = notificationApi?.permission || "default";
      if (!support.supported || permission === "denied") {
        if (!isCurrent(expected)) return state;
        return publish({ phase: support.supported ? PUSH_STATES.DENIED : support.state, permission, subscribed: false,
          busy: false, error: "", support, optedIn: intent(expected) });
      }
      try {
        const registration = await ensureServiceWorker();
        let subscription = permission === "granted" ? await registration.pushManager.getSubscription() : null;
        if (!isCurrent(expected)) return state;
        let desired = intent(expected);
        if (expected.sessionKey && desired === null && recoveryStore) {
          const record = await recoveryStore.get();
          if (!isCurrent(expected)) return state;
          if (record.enabled === true && record.accountId === expected.accountId) {
            await setIntent(true, expected, true);
            desired = true;
          } else if (record.enabled === false && record.accountId === expected.accountId) desired = false;
        }
        if (expected.sessionKey && desired === null && subscription && permission === "granted") {
          await setIntent(true, expected, true); // Migra somente um opt-in já existente no navegador.
          desired = true;
        }
        if (!isCurrent(expected)) return state;
        if (desired === false) return publish({ phase: PUSH_STATES.IDLE, permission, subscribed: false, optedIn: false, busy: false, error: "", support });
        if (job.synchronize && expected.sessionKey && desired === true && permission === "granted") {
          await setIntent(true, expected, true);
          if (!isCurrent(expected)) return state;
          const key = await loadPublicKey(job.force);
          if (!isCurrent(expected)) return state;
          subscription = await repairSubscription(registration, subscription, key, expected);
          if (!subscription || !isCurrent(expected)) return state;
          if (!await synchronizeSubscription(subscription, key, expected, job.force, registration)) return state;
        }
        if (!isCurrent(expected)) return state;
        return publish({ phase: subscription ? PUSH_STATES.SUBSCRIBED : PUSH_STATES.IDLE, permission,
          subscribed: Boolean(subscription), optedIn: desired, busy: false, error: "", support });
      } catch (error) {
        if (!isCurrent(expected)) return state;
        return publish({ phase: PUSH_STATES.ERROR, permission: notificationApi?.permission || "default", subscribed: false,
          busy: false, error: friendlyError(error), support, optedIn: intent(expected) });
      }
    }
    function refresh({ synchronize = false, force = false } = {}) {
      const expected = context();
      if (refreshJob && isCurrent(refreshJob.context)) {
        refreshJob.synchronize ||= synchronize;
        refreshJob.force ||= force;
        return refreshJob.promise;
      }
      const job = { context: expected, synchronize, force, promise: null };
      refreshJob = job;
      job.promise = performRefresh(job).finally(() => { if (refreshJob === job) refreshJob = null; });
      return job.promise;
    }
    function resume(force = false) {
      if (!activeSessionKey || destroyed || navigatorObject?.onLine === false || documentObject?.visibilityState === "hidden") return;
      if (!force && now() - lastResumeAt < resumeCooldownMs) return;
      lastResumeAt = now();
      void refresh({ synchronize: true, force: true });
    }
    function startHeartbeat() {
      if (heartbeat !== null || !windowObject?.setInterval) return;
      heartbeat = windowObject.setInterval(() => resume(), syncIntervalMs);
    }
    async function initialize() {
      const support = inspectPushSupport(environment);
      publish({ support, phase: support.state, busy: false, error: "" });
      if (!support.supported) return state;
      return refresh();
    }
    async function clearOtherAccount(expected) {
      if (!recoveryStore || !expected.accountId) return;
      const record = await recoveryStore.get();
      if (!isCurrent(expected) || !record.accountId || record.accountId === expected.accountId) return;
      await recoveryStore.changeAccount(expected.accountId, record.accountId, intent(expected) === true);
      if (!isCurrent(expected)) return;
      const registration = await ensureServiceWorker();
      const subscription = await registration.pushManager.getSubscription();
      const latest = await recoveryStore.get();
      if (isCurrent(expected) && subscription && subscription.endpoint === record.capability?.endpoint
        && !(latest.enabled === true && latest.capability?.endpoint === subscription.endpoint)) await subscription.unsubscribe();
    }
    async function activateSession(sessionKey, { accountId = "" } = {}) {
      const nextKey = String(sessionKey || "").trim();
      const nextAccount = String(accountId || (/^[0-9a-f-]{36}$/i.test(nextKey) ? nextKey : "")).trim();
      if (nextKey !== activeSessionKey || nextAccount !== activeAccountId) {
        generation += 1;
        activeSessionKey = nextKey;
        activeAccountId = nextAccount;
        lastSynchronizedIdentity = "";
        lastSynchronizedAt = 0;
        publicKeyPromise = null;
        publicKeyLoadedAt = 0;
      }
      if (!activeSessionKey) return refresh();
      startHeartbeat();
      const expected = context();
      try { await clearOtherAccount(expected); }
      catch (error) { return isCurrent(expected) ? publish({ phase: PUSH_STATES.ERROR, subscribed: false, busy: false, error: friendlyError(error) }) : state; }
      if (!isCurrent(expected)) return state;
      return refresh({ synchronize: true });
    }
    function deactivateSession({ accountId = "" } = {}) {
      generation += 1;
      activeSessionKey = "";
      activeAccountId = String(accountId || "");
      lastSynchronizedIdentity = "";
      lastSynchronizedAt = 0;
      if (heartbeat !== null) windowObject?.clearInterval?.(heartbeat);
      heartbeat = null;
      if (activeAccountId) {
        const expected = context();
        return clearOtherAccount(expected).catch(() => {});
      }
    }
    async function enable() {
      const support = inspectPushSupport(environment);
      if (!support.supported) return publish({ phase: support.state, support, error: "" });
      if (!activeSessionKey) return publish({ phase: PUSH_STATES.ERROR, subscribed: false, error: "Entre novamente antes de ativar as notificações." });
      generation += 1;
      const expected = context();
      publish({ phase: PUSH_STATES.LOADING, busy: true, error: "", support });
      const worker = ensureServiceWorker();
      const publicKey = loadPublicKey();
      // A chamada de permissão ocorre no gesto; a recuperação nunca pede permissão.
      let requestedPermission;
      try { requestedPermission = notificationApi.permission === "granted" ? "granted" : notificationApi.requestPermission(); }
      catch (error) { requestedPermission = Promise.reject(error); }
      try {
        const [registration, key, permission] = await Promise.all([worker, publicKey, requestedPermission]);
        if (!isCurrent(expected)) return state;
        if (permission !== "granted") return publish({ phase: permission === "denied" ? PUSH_STATES.DENIED : PUSH_STATES.IDLE,
          permission, subscribed: false, busy: false });
        await setIntent(true, expected);
        if (!isCurrent(expected)) return state;
        const existing = await registration.pushManager.getSubscription();
        const subscription = await repairSubscription(registration, existing, key, expected);
        if (!subscription || !isCurrent(expected)) return state;
        if (!await synchronizeSubscription(subscription, key, expected, true, registration)) return state;
        return publish({ phase: PUSH_STATES.SUBSCRIBED, permission, subscribed: true, optedIn: true, busy: false, error: "" });
      } catch (error) {
        if (!isCurrent(expected)) return state;
        return publish({ phase: PUSH_STATES.ERROR, permission: notificationApi.permission || "default", subscribed: false, busy: false, error: friendlyError(error) });
      }
    }
    async function disable() {
      generation += 1;
      const expected = context();
      publish({ phase: PUSH_STATES.LOADING, busy: true, error: "" });
      try {
        // Revoga intenção/capability antes de qualquer espera de rede.
        await setIntent(false, expected);
        const registration = await ensureServiceWorker();
        const subscription = await registration.pushManager.getSubscription();
        if (!isCurrent(expected)) return state;
        if (subscription) {
          const endpoint = subscriptionToPayload(subscription).endpoint;
          // Interrompe o recebimento neste aparelho mesmo quando a rede está indisponível.
          let localError = null;
          try {
            if (await subscription.unsubscribe() === false) localError = new Error("Não foi possível desativar as notificações neste aparelho. Tente novamente.");
          } catch (error) { localError = error; }
          if (!isCurrent(expected)) return state;
          try {
            if (expected.sessionKey && typeof options.unregisterSubscription === "function") await options.unregisterSubscription(endpoint);
          } catch (error) {
            if (localError) throw error;
            // A assinatura local foi encerrada; o serviço de push invalidará o endpoint remoto.
          }
          if (localError) throw localError;
        }
        if (!isCurrent(expected)) return state;
        lastSynchronizedIdentity = "";
        lastSynchronizedAt = 0;
        return publish({ phase: PUSH_STATES.IDLE, permission: notificationApi?.permission || "default", subscribed: false, optedIn: false, busy: false, error: "" });
      } catch (error) {
        if (!isCurrent(expected)) return state;
        return publish({ phase: PUSH_STATES.ERROR, subscribed: false, busy: false, optedIn: false, error: friendlyError(error) });
      }
    }
    function handleServiceWorkerMessage(event) {
      if (event?.data?.type !== "LC_PUSH_SUBSCRIPTION_CHANGED") return;
      lastSynchronizedIdentity = "";
      publicKeyPromise = null;
      publicKeyLoadedAt = 0;
      resume(true);
    }
    const lifecycleEvents = [[windowObject, "focus", () => resume()], [windowObject, "pageshow", () => resume()],
      [windowObject, "online", () => resume(true)], [documentObject, "visibilitychange", () => resume()],
      [navigatorObject?.serviceWorker, "controllerchange", () => resume(true)],
      [navigatorObject?.serviceWorker, "message", handleServiceWorkerMessage]];
    lifecycleEvents.forEach(([target, type, handler]) => target?.addEventListener?.(type, handler));
    try {
      Promise.resolve(navigatorObject?.permissions?.query?.({ name: "notifications" })).then((status) => {
        if (!status || destroyed) return;
        permissionStatus = status;
        status.addEventListener?.("change", handlePermissionChange);
      }).catch(() => {});
    } catch {}
    function handlePermissionChange() { resume(true); }
    function destroy() {
      deactivateSession();
      destroyed = true;
      lifecycleEvents.forEach(([target, type, handler]) => target?.removeEventListener?.(type, handler));
      permissionStatus?.removeEventListener?.("change", handlePermissionChange);
    }
    return Object.freeze({ initialize, activateSession, deactivateSession, refresh, enable, disable, destroy, getState: () => state });
  }

  return Object.freeze({
    PUSH_STATES,
    inspectPushSupport,
    decodeBase64Url,
    extractApplicationServerKey,
    subscriptionToPayload,
    collectDeviceMetadata,
    createClient,
  });
});
