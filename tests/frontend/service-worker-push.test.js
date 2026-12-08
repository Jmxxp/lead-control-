"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const { randomBytes, randomUUID } = require("node:crypto");
const recoveryApi = require("../../assets/js/push-recovery-store.js");

const {
  focusOrOpenClient,
  parsePushPayload,
  safeUrl,
  recoverPushSubscription,
} = require("../../service-worker.js");

const CONTEXT = {
  origin: "https://app.example.test",
  scopeUrl: "https://app.example.test/lead-control/",
};
const FALLBACK_URL = "https://app.example.test/lead-control/";

test("URL de clique aceita somente a mesma origem dentro do escopo do app", () => {
  assert.equal(
    safeUrl("./?daily_report=2026-09-09", CONTEXT),
    "https://app.example.test/lead-control/?daily_report=2026-09-09",
  );
  assert.equal(safeUrl("https://evil.example/phishing", CONTEXT), FALLBACK_URL);
  assert.equal(safeUrl("https://app.example.test/admin", CONTEXT), FALLBACK_URL);
  assert.equal(safeUrl("/lead-control-falso/", CONTEXT), FALLBACK_URL);
  assert.equal(safeUrl("http://[::1", CONTEXT), FALLBACK_URL);
});

test("payload vazio ou inválido sempre produz notificação visível e segura", () => {
  const empty = parsePushPayload("{inválido", CONTEXT);

  assert.equal(empty.title, "Controle de Leads");
  assert.equal(empty.options.body, "Seu relatório diário está pronto.");
  assert.equal(empty.options.icon, "./assets/icons/app-icon-192.png");
  assert.equal(empty.options.badge, "./assets/icons/favicon-32.png");
  assert.equal(empty.options.tag, "daily-report");
  assert.equal(empty.options.requireInteraction, false);
  assert.deepEqual(empty.options.data, {
    url: FALLBACK_URL,
    reportDate: "",
    storeId: "",
  });
});

test("payload null, primitivo ou com textos em objetos continua gerando fallback visível", () => {
  for (const payload of ["null", "false", "42", "[]", '{"title":{"toString":"invalid"},"body":{},"tag":[]}', '{"notification":[],"data":null}']) {
    const parsed = parsePushPayload(payload, CONTEXT);
    assert.equal(parsed.title, "Controle de Leads");
    assert.equal(parsed.options.body, "Seu relatório diário está pronto.");
    assert.equal(parsed.options.data.url, FALLBACK_URL);
  }
});

test("evento push com leitura inválida ainda executa showNotification dentro de waitUntil", async () => {
  const listeners = {};
  const shown = [];
  const scope = {
    addEventListener(name, handler) { listeners[name] = handler; },
    location: { origin: CONTEXT.origin },
    registration: { scope: CONTEXT.scopeUrl, showNotification(title, options) { shown.push({ title, options }); return Promise.resolve(); } },
  };
  vm.runInNewContext(readFileSync(require.resolve("../../service-worker.js"), "utf8"), { self: scope, URL });
  for (const text of [() => "null", () => { throw new Error("Unreadable push data"); }]) {
    let pending;
    listeners.push({ data: { text }, waitUntil(value) { pending = value; } });
    await pending;
  }
  assert.equal(shown.length, 2);
  assert.ok(shown.every((notification) => notification.title === "Controle de Leads" && notification.options.body));
});

test("payload aninhado preserva conteúdo permitido, limita textos e bloqueia redirecionamento externo", () => {
  const parsed = parsePushPayload(JSON.stringify({
    notification: {
      title: `Resumo ${"x".repeat(120)}`,
      body: `Conteúdo ${"y".repeat(300)}`,
      tag: "relatorio-loja-01",
      renotify: true,
      data: {
        url: "https://malicioso.example/captura",
        report_date: "2026-09-09T12:00:00Z",
        store_id: "store-123",
      },
    },
  }), CONTEXT);

  assert.equal(parsed.title.length, 90);
  assert.equal(parsed.options.body.length, 240);
  assert.equal(parsed.options.tag, "relatorio-loja-01");
  assert.equal(parsed.options.renotify, true);
  assert.deepEqual(parsed.options.data, {
    url: FALLBACK_URL,
    reportDate: "2026-09-09",
    storeId: "store-123",
  });
});

test("clique foca janela que já está exatamente no destino", async () => {
  const events = [];
  const targetUrl = "https://app.example.test/lead-control/?daily_report=1";
  const exact = {
    url: targetUrl,
    async focus() {
      events.push("focus-exact");
      return "focused";
    },
  };
  const clientApi = {
    async matchAll(options) {
      assert.deepEqual(options, { type: "window", includeUncontrolled: true });
      return [exact];
    },
    async openWindow() {
      events.push("open");
    },
  };

  const result = await focusOrOpenClient(clientApi, targetUrl, CONTEXT.origin);

  assert.equal(result, "focused");
  assert.deepEqual(events, ["focus-exact"]);
});

test("clique reaproveita janela da mesma origem, navega e então a coloca em foco", async () => {
  const events = [];
  const targetUrl = "https://app.example.test/lead-control/?daily_report=2";
  const current = {
    url: "https://app.example.test/lead-control/",
    async navigate(url) {
      events.push(["navigate", url]);
    },
    async focus() {
      events.push(["focus"]);
      return "focused-after-navigation";
    },
  };
  const clientApi = {
    async matchAll() {
      return [
        { url: "https://other.example/", focus() {} },
        current,
      ];
    },
    async openWindow(url) {
      events.push(["open", url]);
    },
  };

  const result = await focusOrOpenClient(clientApi, targetUrl, CONTEXT.origin);

  assert.equal(result, "focused-after-navigation");
  assert.deepEqual(events, [
    ["navigate", targetUrl],
    ["focus"],
  ]);
});

test("clique abre nova janela quando não há cliente da mesma origem", async () => {
  const targetUrl = "https://app.example.test/lead-control/?daily_report=3";
  const opened = [];
  const clientApi = {
    async matchAll() {
      return [{ url: "https://other.example/" }];
    },
    async openWindow(url) {
      opened.push(url);
      return "new-window";
    },
  };

  assert.equal(await focusOrOpenClient(clientApi, targetUrl, CONTEXT.origin), "new-window");
  assert.deepEqual(opened, [targetUrl]);
});

async function recoveryHarness({ fetch, existing = true } = {}) {
  const calls = { fetch: [], subscribe: [], unsubscribe: [] };
  const capability = {
    subscriptionId: randomUUID(), renewalToken: randomBytes(32).toString("hex"),
    url: "https://api.example.test/rest/v1/rpc/lc_renew_push_subscription_v1", publicKey: "qa-public-api-key",
    endpoint: "https://push.example.test/previous", applicationServerKey: [4, ...Array(64).fill(0)],
  };
  let current = null;
  function subscription(endpoint) {
    const value = {
      endpoint,
      toJSON() { return { endpoint, expirationTime: null, keys: { p256dh: randomBytes(48).toString("base64"), auth: randomBytes(16).toString("base64") } }; },
      async unsubscribe() { calls.unsubscribe.push(endpoint); if (current === value) current = null; return true; },
    };
    return value;
  }
  const previous = subscription(capability.endpoint);
  if (existing) current = previous;
  const store = recoveryApi.createStore({ scope: CONTEXT.scopeUrl });
  await store.setIntent(true, "agency-a");
  await store.saveCapability(capability, "agency-a");
  const worker = {
    Notification: { permission: "granted" }, AbortController, setTimeout, clearTimeout,
    registration: { scope: CONTEXT.scopeUrl, pushManager: {
      async getSubscription() { return current; },
      async subscribe(options) {
        calls.subscribe.push(options);
        current = subscription(`https://push.example.test/replacement-${calls.subscribe.length}`);
        return current;
      },
    } },
    async fetch(url, options) {
      calls.fetch.push({ url, options, payload: JSON.parse(options.body) });
      return fetch ? fetch(url, options, capability, calls) : { ok: true, json: async () => ({ success: true, subscription_id: capability.subscriptionId }) };
    },
  };
  return { worker, store, calls, capability, previous, subscription };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("SW renova pela capability sem sessão, cookies ou credenciais de usuário", async () => {
  const { worker, store, calls, capability } = await recoveryHarness();
  assert.equal((await recoverPushSubscription(worker, null, store, recoveryApi)).status, "renewed");
  assert.equal(calls.fetch.length, 1);
  const request = calls.fetch[0];
  assert.equal(request.url, capability.url);
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.cache, "no-store");
  assert.equal(request.options.headers.apikey, capability.publicKey);
  assert.equal(request.options.headers.Authorization, undefined);
  assert.equal(request.payload.p_session_token, undefined);
  assert.equal(request.payload.p_subscription_id, capability.subscriptionId);
  assert.equal(request.payload.p_renewal_token, capability.renewalToken);
  assert.equal((await store.get()).pending, false);
});

test("SW não registra sem capability e respeita a desativação explícita", async () => {
  const { worker, store, calls, previous } = await recoveryHarness();
  await store.setIntent(false, "agency-a");
  assert.equal((await recoverPushSubscription(worker, { newSubscription: previous }, store, recoveryApi)).status, "disabled");
  assert.equal(calls.unsubscribe.length, 1);
  await store.setIntent(true, "agency-b");
  assert.equal((await recoverPushSubscription(worker, null, store, recoveryApi)).status, "disabled");
  assert.equal(calls.fetch.length, 0);
  assert.equal(calls.subscribe.length, 0);
});

test("falha de rede mantém a recuperação pendente sem descartar a capability", async () => {
  const { worker, store, calls, capability } = await recoveryHarness({ fetch: async () => { throw new Error("offline"); } });
  assert.equal((await recoverPushSubscription(worker, null, store, recoveryApi)).status, "pending");
  const record = await store.get();
  assert.equal(record.pending, true);
  assert.equal(record.capability.subscriptionId, capability.subscriptionId);
  assert.equal(record.capability.endpoint, capability.endpoint);
  assert.equal(calls.unsubscribe.length, 0);
});

test("requires_resubscribe cria endpoint novo e repete a renovação uma vez", async () => {
  const { worker, store, calls, capability } = await recoveryHarness({ fetch: async (_url, _options, current, history) => ({
    ok: true, json: async () => history.fetch.length === 1
      ? { success: false, requires_resubscribe: true }
      : { success: true, subscription_id: current.subscriptionId },
  }) });
  assert.equal((await recoverPushSubscription(worker, null, store, recoveryApi)).status, "renewed");
  assert.equal(calls.fetch.length, 2);
  assert.equal(calls.subscribe.length, 1);
  assert.deepEqual(calls.unsubscribe, [capability.endpoint]);
  assert.notEqual(calls.fetch[1].payload.p_subscription.endpoint, capability.endpoint);
  assert.equal((await store.get()).capability.endpoint, calls.fetch[1].payload.p_subscription.endpoint);
  assert.equal((await store.get()).pending, false);
});

test("requires_resubscribe repetido termina pendente sem ciclo de novas inscrições", async () => {
  const { worker, store, calls } = await recoveryHarness({ fetch: async () => ({ ok: true, json: async () => ({ success: false, requires_resubscribe: true }) }) });
  assert.equal((await recoverPushSubscription(worker, null, store, recoveryApi)).status, "pending");
  assert.equal(calls.fetch.length, 2);
  assert.equal(calls.subscribe.length, 1);
  assert.equal(calls.unsubscribe.length, 1);
  assert.equal((await store.get()).pending, true);
});

test("pushsubscriptionchange sem newSubscription substitui a inscrição antiga antes de renovar", async () => {
  const { worker, store, calls, previous, capability } = await recoveryHarness();
  assert.equal((await recoverPushSubscription(worker, { newSubscription: null, oldSubscription: previous }, store, recoveryApi)).status, "renewed");
  assert.equal(calls.subscribe.length, 1);
  assert.deepEqual(calls.unsubscribe, [capability.endpoint]);
  assert.equal(calls.fetch.length, 1);
  assert.notEqual(calls.fetch[0].payload.p_subscription.endpoint, capability.endpoint);
});

test("opt-out durante a renovação impede restaurar a capability e desinscreve o endpoint antigo", async () => {
  const posted = deferred();
  const response = deferred();
  const { worker, store, calls, previous } = await recoveryHarness({ fetch: async (_url, _options, capability) => {
    posted.resolve();
    await response.promise;
    return { ok: true, json: async () => ({ success: true, subscription_id: capability.subscriptionId }) };
  } });
  const pending = recoverPushSubscription(worker, { newSubscription: previous }, store, recoveryApi);
  await posted.promise;
  await store.setIntent(false, "agency-a");
  response.resolve();
  assert.equal((await pending).status, "superseded");
  assert.equal(calls.unsubscribe.length, 1);
  assert.equal((await store.get()).enabled, false);
  assert.equal((await store.get()).capability, null);
});

test("cleanup antigo preserva o endpoint adotado por outra conta durante getSubscription", async () => {
  const posted = deferred();
  const response = deferred();
  const cleanupStarted = deferred();
  const cleanupContinue = deferred();
  const { worker, store, calls, previous, capability } = await recoveryHarness({ fetch: async (_url, _options, current) => {
    posted.resolve();
    await response.promise;
    return { ok: true, json: async () => ({ success: true, subscription_id: current.subscriptionId }) };
  } });
  worker.registration.pushManager.getSubscription = async () => {
    cleanupStarted.resolve();
    await cleanupContinue.promise;
    return previous;
  };
  const pending = recoverPushSubscription(worker, { newSubscription: previous }, store, recoveryApi);
  await posted.promise;
  await store.setIntent(false, "agency-b");
  response.resolve();
  await cleanupStarted.promise;
  const nextCapability = { ...capability, subscriptionId: randomUUID(), renewalToken: randomBytes(32).toString("hex") };
  await store.setIntent(true, "agency-b");
  await store.saveCapability(nextCapability, "agency-b");
  cleanupContinue.resolve();
  assert.equal((await pending).status, "superseded");
  assert.equal(calls.unsubscribe.length, 0);
  assert.equal((await store.get()).accountId, "agency-b");
  assert.equal((await store.get()).capability.subscriptionId, nextCapability.subscriptionId);
});
