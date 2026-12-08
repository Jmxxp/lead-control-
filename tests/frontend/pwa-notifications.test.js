"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  PUSH_STATES,
  createClient,
  decodeBase64Url,
  extractApplicationServerKey,
  inspectPushSupport,
} = require("../../assets/js/pwa-notifications.js");
const recoveryApi = require("../../assets/js/push-recovery-store.js");

function base64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function validApplicationServerKey() {
  const bytes = Uint8Array.from({ length: 65 }, (_, index) => index === 0 ? 4 : index);
  return { bytes, encoded: base64Url(bytes) };
}

function createSubscription(overrides = {}) {
  let unsubscribeCalls = 0;
  const serialized = {
    endpoint: "https://push.example.test/subscriptions/device-1",
    expirationTime: 1760000000000,
    keys: {
      p256dh: "public-device-key",
      auth: "auth-secret",
    },
    ...overrides,
  };
  const subscription = {
    endpoint: serialized.endpoint,
    expirationTime: serialized.expirationTime,
    toJSON: () => ({ ...serialized, keys: { ...serialized.keys } }),
    async unsubscribe() {
      unsubscribeCalls += 1;
      return true;
    },
  };
  return { subscription, unsubscribeCalls: () => unsubscribeCalls };
}

function createPushHarness({
  permission = "default",
  existingSubscription = null,
  requestPermissionResult = "granted",
  registerSubscription,
  unregisterSubscription,
  storage,
  clientOptions = {},
  getPublicKey,
  subscribe,
} = {}) {
  const calls = {
    serviceWorkerRegister: [],
    getSubscription: 0,
    subscribe: [],
    requestPermission: 0,
    registerSubscription: [],
    unregisterSubscription: [],
    messageListeners: [],
    states: [],
    windowListeners: {},
    documentListeners: {},
    intervals: [],
  };
  let clock = 1750000000000;
  let currentSubscription = existingSubscription;
  const trackSubscription = (subscription) => {
    const unsubscribe = subscription.unsubscribe.bind(subscription);
    subscription.unsubscribe = async () => {
      const result = await unsubscribe();
      if (result !== false && currentSubscription === subscription) currentSubscription = null;
      return result;
    };
    return subscription;
  };
  if (currentSubscription) trackSubscription(currentSubscription);
  const notificationApi = {
    permission,
    async requestPermission() {
      calls.requestPermission += 1;
      this.permission = requestPermissionResult;
      return requestPermissionResult;
    },
  };
  const registration = {
    pushManager: {
      async getSubscription() {
        calls.getSubscription += 1;
        return currentSubscription;
      },
      async subscribe(options) {
        calls.subscribe.push(options);
        const created = trackSubscription(subscribe ? await subscribe(options) : createSubscription().subscription);
        currentSubscription = created;
        return created;
      },
    },
  };
  const serviceWorker = {
    ready: Promise.resolve(registration),
    async register(url, options) {
      calls.serviceWorkerRegister.push({ url, options });
      return registration;
    },
    addEventListener(type, listener) {
      calls.messageListeners.push({ type, listener });
    },
  };
  const navigatorObject = {
    serviceWorker,
    userAgent: "Lead Control Test Browser",
    language: "pt-BR",
    platform: "TestOS",
    maxTouchPoints: 0,
  };
  const windowObject = {
    crypto: require("node:crypto").webcrypto,
    isSecureContext: true,
    location: { hostname: "app.example.test" },
    PushManager: function PushManager() {},
    matchMedia: () => ({ matches: false }),
    addEventListener(name, handler) { calls.windowListeners[name] = handler; },
    removeEventListener(name) { delete calls.windowListeners[name]; },
    setInterval(handler, interval) { calls.intervals.push({ handler, interval }); return calls.intervals.length; },
    clearInterval() {},
  };
  const documentObject = { visibilityState: "visible", addEventListener(name, handler) { calls.documentListeners[name] = handler; }, removeEventListener(name) { delete calls.documentListeners[name]; } };
  const { encoded } = validApplicationServerKey();
  const client = createClient({
    environment: { windowObject, navigatorObject, notificationApi, documentObject },
    storage,
    now: () => clock,
    serviceWorkerUrl: "./service-worker.js",
    serviceWorkerScope: "./",
    getPublicKey: getPublicKey || (async () => ({ vapid_public_key: encoded })),
    registerSubscription: async (payload, device) => {
      calls.registerSubscription.push({ payload, device });
      return registerSubscription?.(payload, device);
    },
    unregisterSubscription: async (endpoint) => {
      calls.unregisterSubscription.push(endpoint);
      return unregisterSubscription?.(endpoint);
    },
    onStateChange: (state) => calls.states.push(state),
    ...clientOptions,
  });
  return {
    calls,
    client,
    notificationApi,
    registration,
    navigatorObject,
    windowObject,
    documentObject,
    advanceTime(milliseconds) { clock += milliseconds; },
    setSubscription(subscription) { currentSubscription = subscription ? trackSubscription(subscription) : null; },
  };
}

test("VAPID base64url é decodificada sem perder bytes e rejeita chaves inválidas", () => {
  const { bytes, encoded } = validApplicationServerKey();

  assert.deepEqual(decodeBase64Url(encoded), bytes);
  assert.deepEqual(extractApplicationServerKey({ public_key: encoded }), bytes);
  assert.deepEqual(extractApplicationServerKey({ applicationServerKey: encoded }), bytes);
  assert.throws(() => decodeBase64Url("%%%"), /chave pública.*inválida/i);
  assert.throws(() => extractApplicationServerKey(base64Url(Uint8Array.of(4, 1, 2))), /servidor.*inválida/i);

  const wrongPrefix = Uint8Array.from(bytes);
  wrongPrefix[0] = 3;
  assert.throws(() => extractApplicationServerKey(base64Url(wrongPrefix)), /servidor.*inválida/i);
});

const ACCOUNT_A = "00000000-0000-4000-8000-000000000001";
const ACCOUNT_B = "00000000-0000-4000-8000-000000000002";
const SUBSCRIPTION_ID = "00000000-0000-4000-8000-000000000010";
const RENEWAL = { url: "https://db.example.test/rest/v1/rpc/lc_renew_push_subscription_v1", publicKey: "public-anon-key" };
function memoryStorage(accounts = {}, deviceOptOut = false) {
  const data = new Map([["lead-control.push-intent.v1", JSON.stringify({ accounts, deviceOptOut })]]);
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}
function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
function capability(overrides = {}) {
  return { subscriptionId: SUBSCRIPTION_ID, renewalToken: "a".repeat(64), ...RENEWAL,
    endpoint: "https://push.example.test/subscriptions/device-1", applicationServerKey: Array.from(validApplicationServerKey().bytes), ...overrides };
}

test("permissão concedida sozinha não autoriza uma nova assinatura", async () => {
  for (const permission of ["granted", "default", "denied"]) {
    const harness = createPushHarness({ permission });
    await harness.client.activateSession("private-session", { accountId: ACCOUNT_A });
    await harness.client.refresh({ synchronize: true, force: true });
    assert.equal(harness.calls.requestPermission, 0);
    assert.equal(harness.calls.subscribe.length, 0);
    assert.equal(harness.calls.registerSubscription.length, 0);
    harness.client.destroy();
  }
});

test("intenção anterior recupera assinatura perdida sem pedir permissão novamente", async () => {
  const store = recoveryApi.createStore();
  const harness = createPushHarness({ permission: "granted", storage: memoryStorage({ [ACCOUNT_A]: true }),
    clientOptions: { recoveryStore: store, renewal: RENEWAL },
    registerSubscription: async () => ({ success: true, subscription_id: SUBSCRIPTION_ID }) });
  const state = await harness.client.activateSession("private-session-token", { accountId: ACCOUNT_A });
  assert.equal(state.phase, PUSH_STATES.SUBSCRIBED);
  assert.equal(harness.calls.requestPermission, 0);
  assert.equal(harness.calls.subscribe.length, 1);
  const token = harness.calls.registerSubscription[0].payload.renewal_token;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal((await store.get()).capability.renewalToken, token);
  assert.equal(JSON.stringify(await store.get()).includes("private-session-token"), false);
  await harness.client.refresh({ synchronize: true, force: true });
  assert.equal(harness.calls.registerSubscription[1].payload.renewal_token, token);
  harness.client.destroy();
});

test("opt-out persistido bloqueia migração da assinatura antiga e recuperação automática", async () => {
  const existing = createSubscription();
  const harness = createPushHarness({ permission: "granted", existingSubscription: existing.subscription,
    storage: memoryStorage({ [ACCOUNT_A]: false }, true) });
  await harness.client.activateSession("session", { accountId: ACCOUNT_A });
  harness.calls.windowListeners.online();
  await harness.client.refresh({ synchronize: true });
  assert.equal(harness.calls.registerSubscription.length, 0);
  assert.equal(harness.calls.subscribe.length, 0);
  assert.equal(harness.client.getState().optedIn, false);
  assert.equal(harness.client.getState().subscribed, false);
  harness.client.destroy();
});

test("assinatura já autorizada no IndexedDB recupera intenção mesmo após limpar localStorage", async () => {
  const store = recoveryApi.createStore();
  await store.setIntent(true, ACCOUNT_A);
  await store.saveCapability(capability(), ACCOUNT_A);
  const harness = createPushHarness({ permission: "granted", storage: memoryStorage(),
    clientOptions: { recoveryStore: store, renewal: RENEWAL }, registerSubscription: async () => ({ success: true, subscription_id: SUBSCRIPTION_ID }) });
  await harness.client.activateSession("session", { accountId: ACCOUNT_A });
  assert.equal(harness.calls.subscribe.length, 1);
  assert.equal(harness.calls.registerSubscription[0].payload.renewal_token, "a".repeat(64));
  assert.equal(harness.calls.requestPermission, 0);
  harness.client.destroy();
});

test("sincronização verifica chaves completas e volta ao servidor após o intervalo", async () => {
  const harness = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription });
  await harness.client.activateSession("session");
  await harness.client.refresh({ synchronize: true });
  assert.equal(harness.calls.registerSubscription.length, 1);
  harness.setSubscription(createSubscription({ keys: { p256dh: "changed-device-key", auth: "changed-auth" } }).subscription);
  await harness.client.refresh({ synchronize: true });
  assert.equal(harness.calls.registerSubscription.length, 2);
  harness.advanceTime(16 * 60 * 1000);
  await harness.client.refresh({ synchronize: true });
  assert.equal(harness.calls.registerSubscription.length, 3);
  harness.client.destroy();
});

test("assinatura vencida ou com outra VAPID é substituída sem nova solicitação de permissão", async () => {
  for (const variant of ["expired", "key"]) {
    const old = createSubscription(variant === "expired" ? { expirationTime: 1740000000000 } : {});
    if (variant === "key") old.subscription.options = { applicationServerKey: new Uint8Array(65) };
    const harness = createPushHarness({ permission: "granted", existingSubscription: old.subscription });
    const state = await harness.client.activateSession("session");
    assert.equal(old.unsubscribeCalls(), 1);
    assert.equal(harness.calls.subscribe.length, 1);
    assert.equal(harness.calls.requestPermission, 0);
    assert.equal(state.subscribed, true);
    harness.client.destroy();
  }
});

test("endpoint revogado pelo servidor exige assinatura nova e repete registro uma única vez", async () => {
  const old = createSubscription({ endpoint: "https://push.example.test/subscriptions/revoked" });
  let attempt = 0;
  const harness = createPushHarness({ permission: "granted", existingSubscription: old.subscription,
    registerSubscription: async () => ++attempt === 1 ? { success: false, requires_resubscribe: true } : { success: true } });
  const state = await harness.client.activateSession("session");
  assert.equal(old.unsubscribeCalls(), 1);
  assert.equal(harness.calls.subscribe.length, 1);
  assert.equal(harness.calls.registerSubscription.length, 2);
  assert.notEqual(harness.calls.registerSubscription[0].payload.endpoint, harness.calls.registerSubscription[1].payload.endpoint);
  assert.equal(state.phase, PUSH_STATES.SUBSCRIBED);
  harness.client.destroy();

  const rejected = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription,
    registerSubscription: async () => ({ success: false, requires_resubscribe: true }) });
  const failure = await rejected.client.activateSession("session");
  assert.equal(rejected.calls.registerSubscription.length, 2);
  assert.equal(rejected.calls.subscribe.length, 1);
  assert.equal(failure.phase, PUSH_STATES.ERROR);
  assert.equal(failure.subscribed, false);
  rejected.client.destroy();
});

test("retorno ao app e reconexão ressincronizam sem multiplicar chamadas simultâneas", async () => {
  const harness = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription });
  await harness.client.activateSession("session");
  harness.calls.windowListeners.focus();
  harness.calls.windowListeners.pageshow();
  harness.calls.windowListeners.online();
  await harness.client.refresh({ synchronize: true });
  assert.equal(harness.calls.registerSubscription.length, 2);
  harness.documentObject.visibilityState = "hidden";
  harness.calls.windowListeners.online();
  await turn();
  assert.equal(harness.calls.registerSubscription.length, 2);
  harness.client.destroy();
  assert.equal(harness.calls.windowListeners.focus, undefined);
});

test("falha de registro nunca publica assinatura conectada apenas porque existe no navegador", async () => {
  const harness = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription,
    registerSubscription: async () => { throw new Error("servidor offline"); } });
  const state = await harness.client.activateSession("session");
  assert.equal(state.phase, PUSH_STATES.ERROR);
  assert.equal(state.subscribed, false);
  assert.match(state.error, /offline/);
  harness.client.destroy();
});

test("desativar limpa capability antes da rede e registro atrasado não a restaura", async () => {
  const store = recoveryApi.createStore();
  const pending = deferred();
  let registrationStarted = false;
  let clearedBeforeRemote = false;
  const harness = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription,
    clientOptions: { recoveryStore: store, renewal: RENEWAL },
    registerSubscription: async () => { registrationStarted = true; return pending.promise; },
    unregisterSubscription: async () => { const record = await store.get(); clearedBeforeRemote = record.enabled === false && record.capability === null; } });
  const activation = harness.client.activateSession("session", { accountId: ACCOUNT_A });
  while (!registrationStarted) await turn();
  await harness.client.disable();
  pending.resolve({ success: true, subscription_id: SUBSCRIPTION_ID });
  await activation;
  assert.equal(clearedBeforeRemote, true);
  assert.equal((await store.get()).capability, null);
  assert.equal(harness.client.getState().subscribed, false);
  assert.equal(harness.client.getState().optedIn, false);
  harness.client.destroy();
});

test("assinatura criada durante opt-out é descartada antes de qualquer registro", async () => {
  const pending = deferred();
  let started = false;
  const created = createSubscription();
  const harness = createPushHarness({ permission: "granted", storage: memoryStorage({ [ACCOUNT_A]: true }),
    subscribe: async () => { started = true; return pending.promise; } });
  const activation = harness.client.activateSession("session", { accountId: ACCOUNT_A });
  while (!started) await turn();
  await harness.client.disable();
  pending.resolve(created.subscription);
  await activation;
  assert.equal(created.unsubscribeCalls(), 1);
  assert.equal(harness.calls.registerSubscription.length, 0);
  assert.equal(harness.client.getState().subscribed, false);
  harness.client.destroy();
});

test("troca para outra conta remove capability anterior; logout simples a preserva", async () => {
  const store = recoveryApi.createStore();
  await store.setIntent(true, ACCOUNT_A);
  await store.saveCapability(capability(), ACCOUNT_A);
  const old = createSubscription();
  const harness = createPushHarness({ permission: "granted", existingSubscription: old.subscription,
    clientOptions: { recoveryStore: store, renewal: RENEWAL }, registerSubscription: async () => ({ success: true, subscription_id: SUBSCRIPTION_ID }) });
  await harness.client.activateSession("session-a", { accountId: ACCOUNT_A });
  harness.client.deactivateSession();
  assert.equal((await store.get()).capability.subscriptionId, SUBSCRIPTION_ID);
  await harness.client.deactivateSession({ accountId: ACCOUNT_B });
  assert.equal(old.unsubscribeCalls(), 1);
  assert.equal((await store.get()).capability, null);
  assert.equal((await store.get()).accountId, ACCOUNT_B);
  harness.client.destroy();
});

test("store impede capability atrasada após opt-out ou troca de conta", async () => {
  const store = recoveryApi.createStore();
  await store.setIntent(true, ACCOUNT_A);
  await store.saveCapability(capability(), ACCOUNT_A);
  await store.setIntent(false, ACCOUNT_A);
  await store.saveCapability(capability(), ACCOUNT_A);
  assert.equal((await store.get()).capability, null);
  await store.setIntent(true, ACCOUNT_B);
  await store.saveCapability(capability(), ACCOUNT_A);
  assert.equal((await store.get()).capability, null);
  await store.changeAccount(ACCOUNT_A, "stale-owner", false);
  assert.equal((await store.get()).accountId, ACCOUNT_B);
  assert.equal((await store.get()).enabled, true);
});

test("heartbeat de uma aba antiga não retoma opt-out nem assume a conta de outra aba", async () => {
  for (const nextAccount of [ACCOUNT_A, ACCOUNT_B]) {
    const store = recoveryApi.createStore();
    const harness = createPushHarness({ permission: "granted", existingSubscription: createSubscription().subscription,
      clientOptions: { recoveryStore: store, renewal: RENEWAL },
      registerSubscription: async () => ({ success: true, subscription_id: SUBSCRIPTION_ID }) });
    await harness.client.activateSession("session-a", { accountId: ACCOUNT_A });
    await store.setIntent(nextAccount === ACCOUNT_B, nextAccount);
    if (nextAccount === ACCOUNT_B) await store.saveCapability(capability({ renewalToken: "b".repeat(64) }), ACCOUNT_B);
    const state = await harness.client.refresh({ synchronize: true, force: true });
    assert.equal(harness.calls.registerSubscription.length, 1);
    assert.equal(state.phase, PUSH_STATES.ERROR);
    assert.equal(state.subscribed, false);
    assert.equal((await store.get()).accountId, nextAccount);
    assert.equal((await store.get()).enabled, nextAccount === ACCOUNT_B);
    harness.client.destroy();
  }
});

test("conta previamente autorizada recebe nova capability ao substituir a conta anterior", async () => {
  const store = recoveryApi.createStore();
  await store.setIntent(true, ACCOUNT_A);
  await store.saveCapability(capability(), ACCOUNT_A);
  const old = createSubscription();
  const harness = createPushHarness({ permission: "granted", existingSubscription: old.subscription,
    storage: memoryStorage({ [ACCOUNT_B]: true }), clientOptions: { recoveryStore: store, renewal: RENEWAL },
    registerSubscription: async () => ({ success: true, subscription_id: SUBSCRIPTION_ID }) });
  const state = await harness.client.activateSession("session-b", { accountId: ACCOUNT_B });
  assert.equal(old.unsubscribeCalls(), 1);
  assert.equal(state.subscribed, true);
  assert.equal((await store.get()).accountId, ACCOUNT_B);
  assert.equal((await store.get()).capability.subscriptionId, SUBSCRIPTION_ID);
  assert.notEqual((await store.get()).capability.renewalToken, "a".repeat(64));
  harness.client.destroy();
});

test("iPhone e iPad exigem instalação na Tela de Início antes do Web Push", () => {
  const common = {
    windowObject: {
      isSecureContext: true,
      location: { hostname: "app.example.test" },
      PushManager: function PushManager() {},
      matchMedia: () => ({ matches: false }),
    },
    navigatorObject: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      platform: "iPhone",
      serviceWorker: {},
    },
    notificationApi: { permission: "default" },
  };

  const browserResult = inspectPushSupport(common);
  assert.equal(browserResult.supported, false);
  assert.equal(browserResult.state, PUSH_STATES.NEEDS_INSTALL);
  assert.equal(browserResult.appleMobile, true);
  assert.equal(browserResult.standalone, false);

  const installedResult = inspectPushSupport({
    ...common,
    navigatorObject: { ...common.navigatorObject, standalone: true },
  });
  assert.equal(installedResult.supported, true);
  assert.equal(installedResult.state, PUSH_STATES.IDLE);
  assert.equal(installedResult.standalone, true);

  const iPadDesktopUa = inspectPushSupport({
    ...common,
    navigatorObject: {
      ...common.navigatorObject,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)",
      platform: "MacIntel",
      maxTouchPoints: 5,
    },
  });
  assert.equal(iPadDesktopUa.state, PUSH_STATES.NEEDS_INSTALL);
});

test("ativação pede permissão no gesto do usuário, assina com VAPID e registra payload seguro", async () => {
  const harness = createPushHarness();

  await harness.client.initialize();
  await harness.client.activateSession("agency-1:opaque-session");
  const state = await harness.client.enable();

  assert.equal(harness.calls.requestPermission, 1);
  assert.equal(harness.calls.serviceWorkerRegister.length, 1);
  assert.deepEqual(harness.calls.serviceWorkerRegister[0], {
    url: "./service-worker.js",
    options: { scope: "./", updateViaCache: "none" },
  });
  assert.equal(harness.calls.subscribe.length, 1);
  assert.equal(harness.calls.subscribe[0].userVisibleOnly, true);
  assert.deepEqual(harness.calls.subscribe[0].applicationServerKey, validApplicationServerKey().bytes);
  assert.equal(harness.calls.registerSubscription.length, 1);
  assert.deepEqual(harness.calls.registerSubscription[0].payload, {
    endpoint: "https://push.example.test/subscriptions/device-1",
    expiration_time: 1760000000000,
    keys: { p256dh: "public-device-key", auth: "auth-secret" },
    content_encoding: "aes128gcm",
  });
  assert.equal(harness.calls.registerSubscription[0].device.user_agent, "Lead Control Test Browser");
  assert.equal(harness.calls.registerSubscription[0].device.language, "pt-BR");
  assert.equal(harness.calls.registerSubscription[0].device.platform, "TestOS");
  assert.equal(harness.calls.registerSubscription[0].device.display_mode, "browser");
  assert.equal(state.phase, PUSH_STATES.SUBSCRIBED);
  assert.equal(state.permission, "granted");
  assert.equal(state.subscribed, true);
  assert.equal(state.busy, false);
});

test("sessão autenticada sincroniza assinatura já existente apenas uma vez por endpoint", async () => {
  const existing = createSubscription({ endpoint: "https://push.example.test/subscriptions/existing" });
  const harness = createPushHarness({
    permission: "granted",
    existingSubscription: existing.subscription,
  });

  const active = await harness.client.activateSession("agency-2:opaque-session");
  await harness.client.refresh({ synchronize: true });

  assert.equal(active.phase, PUSH_STATES.SUBSCRIBED);
  assert.equal(active.subscribed, true);
  assert.equal(harness.calls.subscribe.length, 0);
  assert.equal(harness.calls.registerSubscription.length, 1);
  assert.equal(
    harness.calls.registerSubscription[0].payload.endpoint,
    "https://push.example.test/subscriptions/existing",
  );
});

test("troca de sessão durante a leitura não registra assinatura no usuário errado", async () => {
  const existing = createSubscription({ endpoint: "https://push.example.test/subscriptions/session-race" });
  const harness = createPushHarness({ permission: "granted" });
  let releaseSubscription;
  harness.registration.pushManager.getSubscription = () => new Promise((resolve) => {
    releaseSubscription = () => resolve(existing.subscription);
  });

  const activation = harness.client.activateSession("agency-old:opaque-session");
  while (!releaseSubscription) await new Promise((resolve) => setImmediate(resolve));
  harness.client.deactivateSession();
  releaseSubscription();
  await activation;

  assert.equal(harness.calls.registerSubscription.length, 0);
});

test("desativação encerra primeiro a assinatura local e depois remove o endpoint no servidor", async () => {
  const order = [];
  const existing = createSubscription();
  existing.subscription.unsubscribe = async () => {
    order.push("browser");
    return true;
  };
  const harness = createPushHarness({
    permission: "granted",
    existingSubscription: existing.subscription,
    unregisterSubscription: async () => order.push("server"),
  });

  await harness.client.activateSession("agency-3:opaque-session");
  const state = await harness.client.disable();

  assert.deepEqual(order, ["browser", "server"]);
  assert.deepEqual(harness.calls.unregisterSubscription, [
    "https://push.example.test/subscriptions/device-1",
  ]);
  assert.equal(state.phase, PUSH_STATES.IDLE);
  assert.equal(state.subscribed, false);
});

test("desativação interrompe notificações locais mesmo com o servidor indisponível", async () => {
  const existing = createSubscription();
  const harness = createPushHarness({
    permission: "granted",
    existingSubscription: existing.subscription,
    unregisterSubscription: async () => {
      throw new Error("backend indisponível");
    },
  });

  await harness.client.activateSession("agency-4:opaque-session");
  const state = await harness.client.disable();

  assert.equal(existing.unsubscribeCalls(), 1);
  assert.equal(state.phase, PUSH_STATES.IDLE);
  assert.equal(state.subscribed, false);
  assert.equal(state.optedIn, false);
  await harness.client.refresh({ synchronize: true, force: true });
  assert.equal(harness.calls.subscribe.length, 0);
  assert.equal(harness.calls.registerSubscription.length, 1);
});

test("permissão negada não cria assinatura nem envia dados ao backend", async () => {
  const harness = createPushHarness({ requestPermissionResult: "denied" });

  await harness.client.activateSession("agency-5:opaque-session");
  const state = await harness.client.enable();

  assert.equal(state.phase, PUSH_STATES.DENIED);
  assert.equal(state.subscribed, false);
  assert.equal(harness.calls.subscribe.length, 0);
  assert.equal(harness.calls.registerSubscription.length, 0);
});
