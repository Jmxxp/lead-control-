(function installLeadControlServiceWorker(scope) {
  "use strict";

  const DEFAULT_TITLE = "Controle de Leads";
  const DEFAULT_BODY = "Seu relatório diário está pronto.";
  const DEFAULT_ICON = "./assets/icons/app-icon-192.png";
  const DEFAULT_BADGE = "./assets/icons/favicon-32.png";
  const MAX_TITLE_LENGTH = 90;
  const MAX_BODY_LENGTH = 240;
  try {
    if (scope?.importScripts && !scope.LeadControlPushRecoveryStore) scope.importScripts("./assets/js/push-recovery-store.js");
  } catch {}
  const recoveryApi = scope?.LeadControlPushRecoveryStore
    || (typeof LeadControlPushRecoveryStore !== "undefined" ? LeadControlPushRecoveryStore : null);
  const recoveryStore = recoveryApi?.createStore({ indexedDB: scope?.indexedDB, scope: scope?.registration?.scope || "./" });

  async function notifySubscriptionChanged() {
    try {
      const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
      windows.forEach((client) => client.postMessage({ type: "LC_PUSH_SUBSCRIPTION_CHANGED" }));
    } catch {}
  }

  async function recoverPushSubscription(worker, event, store, api) {
    if (!store || !api) return { status: "unconfigured" };
    const record = await store.get();
    if (record.enabled !== true || !record.capability) {
      if (record.enabled === false && event?.newSubscription) { try { await event.newSubscription.unsubscribe(); } catch {} }
      return { status: "disabled" };
    }
    const capability = api.normalizeCapability(record.capability);
    if (!capability) return { status: "unconfigured" };
    await store.markPending(capability);
    const matches = (value) => value.enabled === true && value.accountId === record.accountId
      && api.sameCapability(value.capability, capability);
    const applicationServerKey = Uint8Array.from(capability.applicationServerKey);
    let subscription;
    async function discardIfDisabled(candidate) {
      if (!candidate) return;
      const browserSubscription = await worker.registration.pushManager.getSubscription();
      const latest = await store.get();
      if (latest.enabled === false && browserSubscription?.endpoint === candidate.endpoint) { try { await candidate.unsubscribe(); } catch {} }
    }
    async function subscribe() {
      if (!matches(await store.get())) return null;
      const permission = worker.Notification?.permission || await worker.registration.pushManager.permissionState?.({ userVisibleOnly: true, applicationServerKey });
      if (permission && permission !== "granted") return null;
      const created = await worker.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      if (!matches(await store.get())) { await discardIfDisabled(created); return null; }
      return created;
    }
    async function postRenewal(payload) {
      const Controller = worker.AbortController || (typeof AbortController !== "undefined" ? AbortController : null);
      const controller = Controller ? new Controller() : null;
      const schedule = worker.setTimeout?.bind(worker) || setTimeout;
      const cancel = worker.clearTimeout?.bind(worker) || clearTimeout;
      const timer = controller ? schedule(() => controller.abort(), 10000) : null;
      try {
        const response = await worker.fetch(capability.url, {
          method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
          headers: { "Content-Type": "application/json", apikey: capability.publicKey },
          body: JSON.stringify({ p_subscription_id: capability.subscriptionId, p_renewal_token: capability.renewalToken, p_subscription: payload }),
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (!response.ok) throw new Error("Renovação indisponível.");
        return await response.json();
      } finally { if (timer !== null) cancel(timer); }
    }
    try {
      if (!matches(await store.get())) return { status: "superseded" };
      subscription = event?.newSubscription || await worker.registration.pushManager.getSubscription();
      if (event && !event.newSubscription && subscription
        && subscription.endpoint === (event.oldSubscription?.endpoint || capability.endpoint)) {
        if (!matches(await store.get())) return { status: "superseded" };
        const removed = await subscription.unsubscribe();
        if (removed === false) throw new Error("Assinatura antiga ainda ativa.");
        subscription = null;
      }
      if (!subscription) subscription = await subscribe();
      if (!subscription) return { status: "pending" };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!matches(await store.get())) { await discardIfDisabled(subscription); return { status: "superseded" }; }
        const payload = api.subscriptionPayload(subscription);
        const result = await postRenewal(payload);
        if (!matches(await store.get())) { await discardIfDisabled(subscription); return { status: "superseded" }; }
        if (result?.requires_resubscribe === true) {
          if (attempt) throw new Error("A renovação precisa de confirmação no aplicativo.");
          const removed = await subscription.unsubscribe();
          if (removed === false) throw new Error("Assinatura antiga ainda ativa.");
          subscription = await subscribe();
          if (!subscription) return { status: "pending" };
          continue;
        }
        if (result?.success !== true || result.subscription_id !== capability.subscriptionId) throw new Error("Renovação não confirmada.");
        await store.markSynchronized(payload.endpoint, capability);
        return { status: "renewed" };
      }
    } catch {
      await store.markPending(capability);
      return { status: "pending" };
    }
  }

  function boundedText(value, fallback, limit) {
    const normalized = typeof value === "string" ? value.trim()
      : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    return (normalized || fallback).slice(0, limit);
  }

  function safeUrl(value, { origin, scopeUrl }) {
    const fallback = new URL("./", scopeUrl).href;
    try {
      const candidate = new URL(String(value || "./"), scopeUrl);
      const scopeAddress = new URL(scopeUrl);
      if (candidate.origin !== origin) return fallback;
      if (!candidate.pathname.startsWith(scopeAddress.pathname)) return fallback;
      return candidate.href;
    } catch {
      return fallback;
    }
  }

  function parsePushPayload(rawPayload, context) {
    let payload = {};
    try {
      const parsed = rawPayload && typeof rawPayload === "object"
        ? rawPayload
        : JSON.parse(String(rawPayload || "{}"));
      payload = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {}
    const source = payload.notification && typeof payload.notification === "object" && !Array.isArray(payload.notification)
      ? payload.notification
      : payload;
    const data = source.data && typeof source.data === "object" && !Array.isArray(source.data) ? source.data : {};
    const targetUrl = safeUrl(data.url || source.url || "./", context);
    const tag = boundedText(source.tag, "daily-report", 128);

    return {
      title: boundedText(source.title, DEFAULT_TITLE, MAX_TITLE_LENGTH),
      options: {
        body: boundedText(source.body, DEFAULT_BODY, MAX_BODY_LENGTH),
        icon: DEFAULT_ICON,
        badge: DEFAULT_BADGE,
        tag,
        renotify: source.renotify === true,
        requireInteraction: false,
        data: {
          url: targetUrl,
          reportDate: boundedText(data.reportDate || data.report_date, "", 10),
          storeId: boundedText(data.storeId || data.store_id, "", 80),
        },
      },
    };
  }

  async function focusOrOpenClient(clientApi, targetUrl, origin) {
    const windows = await clientApi.matchAll({ type: "window", includeUncontrolled: true });
    const exact = windows.find((client) => client.url === targetUrl);
    if (exact) return exact.focus();

    const sameOrigin = windows.find((client) => {
      try {
        return new URL(client.url).origin === origin;
      } catch {
        return false;
      }
    });
    if (sameOrigin) {
      if (typeof sameOrigin.navigate === "function") await sameOrigin.navigate(targetUrl);
      return sameOrigin.focus();
    }
    return clientApi.openWindow?.(targetUrl);
  }

  if (scope?.addEventListener) {
    scope.addEventListener("install", (event) => {
      event.waitUntil(scope.skipWaiting());
    });

    scope.addEventListener("activate", (event) => {
      event.waitUntil((async () => {
        await scope.clients.claim();
        try {
          const saved = await recoveryStore?.get();
          if (saved?.enabled === true && saved.pending) await recoverPushSubscription(scope, null, recoveryStore, recoveryApi);
        } catch {}
      })());
    });

    scope.addEventListener("push", (event) => {
      let rawPayload = "{}";
      try { rawPayload = event.data?.text?.() || "{}"; } catch {}
      const notification = parsePushPayload(rawPayload, {
        origin: scope.location.origin,
        scopeUrl: scope.registration.scope,
      });
      event.waitUntil(scope.registration.showNotification(notification.title, notification.options));
    });

    scope.addEventListener("notificationclick", (event) => {
      event.notification?.close?.();
      const targetUrl = safeUrl(event.notification?.data?.url, {
        origin: scope.location.origin,
        scopeUrl: scope.registration.scope,
      });
      event.waitUntil(focusOrOpenClient(scope.clients, targetUrl, scope.location.origin));
    });

    scope.addEventListener("pushsubscriptionchange", (event) => {
      event.waitUntil((async () => {
        try { await recoverPushSubscription(scope, event, recoveryStore, recoveryApi); }
        finally { await notifySubscriptionChanged(); }
      })());
    });
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { safeUrl, parsePushPayload, focusOrOpenClient, recoverPushSubscription };
  }
})(typeof self !== "undefined" ? self : null);
