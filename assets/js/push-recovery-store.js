(function exposePushRecoveryStore(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LeadControlPushRecoveryStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createPushRecoveryStoreApi() {
  "use strict";

  const EMPTY = Object.freeze({ enabled: null, accountId: "", capability: null, pending: false });
  const copy = (value) => JSON.parse(JSON.stringify(value || EMPTY));
  const sameCapability = (left, right) => Boolean(left && right
    && left.subscriptionId === right.subscriptionId && left.renewalToken === right.renewalToken);

  function normalizeCapability(value) {
    if (!value || !/^[0-9a-f-]{36}$/i.test(String(value.subscriptionId || ""))
      || !/^[0-9a-f]{64}$/i.test(String(value.renewalToken || ""))) return null;
    let url;
    try {
      url = new URL(value.url);
      if (url.username || url.password || url.hash || url.protocol !== "https:") return null;
    } catch { return null; }
    const publicKey = String(value.publicKey || "");
    const endpoint = String(value.endpoint || "");
    if (!publicKey || publicKey.length > 4096 || !endpoint.startsWith("https://")) return null;
    const applicationServerKey = Array.from(value.applicationServerKey || []);
    if (applicationServerKey.length !== 65 || applicationServerKey[0] !== 4
      || applicationServerKey.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return null;
    return { subscriptionId: String(value.subscriptionId), renewalToken: String(value.renewalToken),
      url: url.href, publicKey, endpoint, applicationServerKey };
  }

  function subscriptionPayload(subscription) {
    const json = subscription?.toJSON?.() || {};
    const endpoint = String(json.endpoint || subscription?.endpoint || "");
    const p256dh = String(json.keys?.p256dh || "");
    const auth = String(json.keys?.auth || "");
    if (!endpoint.startsWith("https://") || !p256dh || !auth) throw new Error("Assinatura de notificações incompleta.");
    return { endpoint, expiration_time: json.expirationTime ?? subscription?.expirationTime ?? null,
      keys: { p256dh, auth }, content_encoding: "aes128gcm" };
  }

  function createStore({ indexedDB: databaseFactory, scope = "./" } = {}) {
    const factory = databaseFactory || (typeof indexedDB !== "undefined" ? indexedDB : null);
    const key = String(scope);
    let databasePromise = null;
    let memory = copy(EMPTY);

    async function database() {
      if (!factory) return null;
      if (!databasePromise) databasePromise = new Promise((resolve) => {
        let request;
        try { request = factory.open("lead-control-push-recovery-v1", 1); } catch { resolve(null); return; }
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("contexts")) request.result.createObjectStore("contexts");
        };
        request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
        request.onerror = request.onblocked = () => resolve(null);
      });
      return databasePromise;
    }

    async function get() {
      const db = await database();
      if (!db) return copy(memory);
      return new Promise((resolve) => {
        try {
          const transaction = db.transaction("contexts", "readonly");
          const request = transaction.objectStore("contexts").get(key);
          request.onsuccess = () => { memory = copy(request.result); resolve(copy(memory)); };
          request.onerror = () => resolve(copy(memory));
          transaction.onabort = () => resolve(copy(memory));
        } catch { resolve(copy(memory)); }
      });
    }

    async function update(transform) {
      const db = await database();
      if (!db) { memory = copy(transform(copy(memory))); return copy(memory); }
      return new Promise((resolve, reject) => {
        try {
          const transaction = db.transaction("contexts", "readwrite");
          const store = transaction.objectStore("contexts");
          const request = store.get(key);
          let next;
          request.onsuccess = () => {
            try { next = copy(transform(copy(request.result))); store.put(next, key); }
            catch (error) { transaction.abort(); reject(error); }
          };
          transaction.oncomplete = () => { memory = next; resolve(copy(next)); };
          transaction.onerror = transaction.onabort = () => reject(new Error("Não foi possível salvar a recuperação das notificações neste aparelho."));
        } catch (error) { reject(error); }
      });
    }

    return Object.freeze({
      get,
      setIntent(enabled, accountId = "") {
        return update((record) => ({ enabled: enabled === true, accountId: String(accountId),
          capability: enabled === true && record.accountId === String(accountId) ? record.capability : null,
          pending: enabled === true && record.accountId === String(accountId) ? record.pending : false }));
      },
      changeAccount(accountId, expectedAccountId, enabled = false) {
        return update((record) => record.accountId === String(expectedAccountId)
          ? { enabled: enabled === true, accountId: String(accountId), capability: null, pending: false } : record);
      },
      setAuthorizedIntent(accountId) {
        return update((record) => record.enabled !== false && (!record.accountId || record.accountId === String(accountId))
          ? { ...record, enabled: true, accountId: String(accountId) } : record);
      },
      saveCapability(value, accountId) {
        const capability = normalizeCapability(value);
        if (!capability) return Promise.reject(new Error("Configuração de recuperação das notificações inválida."));
        return update((record) => record.enabled === true && record.accountId === String(accountId)
          ? { ...record, capability, pending: false } : record);
      },
      markPending(expectedCapability = null) {
        return update((record) => record.enabled === true && record.capability
          && (!expectedCapability || sameCapability(record.capability, expectedCapability))
          ? { ...record, pending: true } : record);
      },
      markSynchronized(endpoint, expectedCapability) {
        return update((record) => record.enabled === true && sameCapability(record.capability, expectedCapability)
          ? { ...record, pending: false, capability: { ...record.capability, endpoint: String(endpoint) } } : record);
      },
    });
  }

  return Object.freeze({ createStore, normalizeCapability, subscriptionPayload, sameCapability });
});
