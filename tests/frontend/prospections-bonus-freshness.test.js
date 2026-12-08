"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/prospections.js"), "utf8");
const marker = "  window.ProspectionsModule = {";
const stores = [{ id: "store-a", name: "Centro", prospectionEnabled: true }, { id: "store-b", name: "Jardim", prospectionEnabled: true }];

function prospect(overrides = {}) {
  return {
    id: "prospect-ana", store_id: "store-a", store_name: "Centro", name: "Cliente da Ana",
    professional_id: "ana", professional_name: "Ana", created_at: "2026-06-25T18:39:00Z",
    returned_at: "2026-11-30T14:14:00Z", purchased_at: "2026-11-30T14:14:00Z",
    purchase_amount: 150, purchase_order: "QA-OS-150", ...overrides,
  };
}

function purchase(overrides = {}) {
  return {
    prospection_id: "prospect-ana", store_id: "store-a", store_name: "Centro", customer_name: "Cliente da Ana",
    professional_id: "ana", professional_name: "Ana", purchased_at: "2026-11-30T14:14:00Z",
    purchase_amount: 150, purchase_order: "QA-OS-150", bonus_minimum: 300, bonus_amount: 20,
    bonus_eligible: false, bonus_awarded_amount: 0, bonus_credit_status: "below_minimum", ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function setup({ rpc, cachedProspects = [], cachedPurchases = [] } = {}) {
  assert.ok(source.includes(marker));
  const hooks = {};
  const calls = [];
  const messages = [];
  const root = {
    innerHTML: "", addEventListener() {}, querySelector() { return null; },
    querySelectorAll(selector) {
      return selector === ".prospection-dialog-backdrop" && this.innerHTML
        ? [{ remove: () => { this.innerHTML = ""; } }] : [];
    },
    insertAdjacentHTML(_position, markup) { this.innerHTML += markup; },
  };
  const window = { __testHooks: hooks, addEventListener() {} };
  const instrumented = source.replace(marker, `
    Object.assign(window.__testHooks, {
      openBonus, closeDialogs, bonusRows, bonusEventRows, bonusProfessionalPerformanceMarkup, bonusPurchaseListMarkup,
      setFixture(context) {
        bridge = context.bridge;
        active = true;
        selectedStoreId = "store-a";
        selectedAgencyId = "";
        bonusStoreId = "store-a";
        bonusStartDate = "2026-11-30";
        bonusEndDate = "2026-12-06";
        bonusProfessionalId = "all";
        prospects = context.prospects.map(mapProspect);
        bonusPurchases = context.purchases.map(mapBonusPurchase);
      },
      snapshot() { return { prospects, bonusPurchases, bonusStartDate, bonusEndDate }; },
      setRange(start, end) { bonusStartDate = start; bonusEndDate = end; },
      replaceBridge(nextBridge) { bridge = nextBridge; },
      setProfessional(id) { bonusProfessionalId = id; },
    });
  ${marker}`);
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); }
  }
  vm.runInNewContext(instrumented, {
    Date: FixedDate, window,
    requestAnimationFrame(callback) { callback(); },
    document: {
      querySelector(selector) { return selector === "#prospectionView" ? root : null; },
      addEventListener() {}, body: { classList: { add() {}, remove() {}, contains() { return false; } } },
    },
  }, { filename: "prospections.js" });
  const bridge = {
    profile: { id: "admin", role: "admin", sessionToken: "session-a" }, stores,
    notify(...args) { messages.push(args); },
    rpc(name, args) {
      calls.push({ name, args });
      return rpc ? rpc(name, args) : Promise.resolve(name === "lc_list_prospections" ? [prospect()] : [purchase()]);
    },
  };
  hooks.setFixture({ bridge, prospects: cachedProspects, purchases: cachedPurchases });
  return { hooks, root, bridge, calls, messages, api: window.ProspectionsModule };
}

const recordIds = (rows) => Array.from(rows, (row) => row.id);
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("abrir bônus atualiza as três atividades e corrige cache sem retorno para 0 criadas, 1 retorno e 1 compra", async () => {
  const { hooks, calls, root } = setup({ cachedProspects: [prospect({ returned_at: null, purchased_at: null, purchase_amount: null, purchase_order: null })] });
  assert.equal(hooks.bonusEventRows(["store-a"], "returnedAt").length, 0);
  await hooks.openBonus("store-a");
  assert.deepEqual(calls.map((call) => call.name).sort(), ["lc_list_prospection_bonus_purchases", "lc_list_prospections"].sort());
  const args = calls.find((call) => call.name === "lc_list_prospection_bonus_purchases").args;
  assert.equal(args.p_store_id, "store-a");
  assert.equal(args.p_start_date, "2026-11-30");
  assert.equal(args.p_end_date, "2026-12-06");
  assert.equal(hooks.bonusEventRows(["store-a"], "createdAt").length, 0);
  assert.equal(hooks.bonusEventRows(["store-a"], "returnedAt").length, 1);
  assert.equal(hooks.bonusRows(["store-a"]).length, 1);
  assert.equal(hooks.bonusRows(["store-a"])[0].purchaseAmount, 150);
  assert.equal(hooks.bonusRows(["store-a"])[0].bonusEligible, false);
  assert.equal(hooks.bonusRows(["store-a"])[0].bonusAwardedAmount, 0);
  assert.match(root.innerHTML, /QA-OS-150/);
  assert.match(root.innerHTML, /150,00/);
});

test("eventos e compras só substituem o cache quando as duas consultas terminam", async () => {
  for (const firstName of ["lc_list_prospections", "lc_list_prospection_bonus_purchases"]) {
    const requests = new Map();
    const { hooks, root } = setup({
      cachedProspects: [prospect({ id: "old-prospect" })],
      cachedPurchases: [purchase({ prospection_id: "old-purchase" })],
      rpc(name) { const request = deferred(); requests.set(name, request); return request.promise; },
    });
    const before = hooks.snapshot();
    const loading = hooks.openBonus("store-a");
    assert.equal(requests.size, 2);
    requests.get(firstName).resolve(firstName === "lc_list_prospections" ? [prospect()] : [purchase()]);
    await flush();
    assert.equal(hooks.snapshot().prospects, before.prospects, firstName);
    assert.equal(hooks.snapshot().bonusPurchases, before.bonusPurchases, firstName);
    assert.doesNotMatch(root.innerHTML, /prospection-performance-table/, firstName);
    const secondName = firstName === "lc_list_prospections" ? "lc_list_prospection_bonus_purchases" : "lc_list_prospections";
    requests.get(secondName).resolve(secondName === "lc_list_prospections" ? [prospect()] : [purchase()]);
    await loading;
    assert.deepEqual(recordIds(hooks.snapshot().prospects), ["prospect-ana"]);
    assert.deepEqual(recordIds(hooks.snapshot().bonusPurchases), ["prospect-ana"]);
  }
});

test("falha em uma consulta preserva os dois caches e não apresenta um relatório misto", async () => {
  for (const failedName of ["lc_list_prospections", "lc_list_prospection_bonus_purchases"]) {
    const requests = new Map();
    const { hooks, root, messages } = setup({
      cachedProspects: [prospect({ id: "old-prospect" })],
      cachedPurchases: [purchase({ prospection_id: "old-purchase" })],
      rpc(name) { const request = deferred(); requests.set(name, request); return request.promise; },
    });
    const before = hooks.snapshot();
    const loading = hooks.openBonus("store-a");
    requests.get(failedName).reject(new Error("Falha de conexão na conferência"));
    await loading;
    for (const [name, request] of requests) {
      if (name !== failedName) request.resolve(name === "lc_list_prospections" ? [prospect()] : [purchase()]);
    }
    await flush();
    assert.equal(hooks.snapshot().prospects, before.prospects, failedName);
    assert.equal(hooks.snapshot().bonusPurchases, before.bonusPurchases, failedName);
    assert.doesNotMatch(root.innerHTML, /prospection-performance-table/, failedName);
    assert.equal(messages.length, 1, failedName);
    assert.match(messages[0][0], /Falha de conexão/, failedName);
  }
});

test("respostas de um período anterior não substituem o recorte mais recente", async () => {
  const requests = [];
  const { hooks, root } = setup({ rpc(name, args) { const request = deferred(); requests.push({ name, args, ...request }); return request.promise; } });
  const first = hooks.openBonus("store-a");
  hooks.setRange("2026-12-07", "2026-12-08");
  const second = hooks.openBonus("store-a");
  assert.equal(requests.length, 4);
  const latestProspect = prospect({ id: "latest", created_at: "2026-12-07T15:00:00-03:00", returned_at: "2026-12-08T12:00:00-03:00", purchased_at: "2026-12-08T12:00:00-03:00" });
  const latestPurchase = purchase({ prospection_id: "latest", purchased_at: "2026-12-08T12:00:00-03:00" });
  for (const request of requests.slice(2)) request.resolve(request.name === "lc_list_prospections" ? [latestProspect] : [latestPurchase]);
  await second;
  const currentHTML = root.innerHTML;
  for (const request of requests.slice(0, 2)) request.resolve(request.name === "lc_list_prospections" ? [prospect()] : [purchase()]);
  await first;
  assert.deepEqual(recordIds(hooks.snapshot().prospects), ["latest"]);
  assert.deepEqual(recordIds(hooks.snapshot().bonusPurchases), ["latest"]);
  assert.equal(root.innerHTML, currentHTML);
  assert.equal(hooks.snapshot().bonusStartDate, "2026-12-07");
  assert.equal(hooks.snapshot().bonusEndDate, "2026-12-08");
  const ranges = requests.filter((request) => request.name === "lc_list_prospection_bonus_purchases");
  assert.equal(ranges[0].args.p_start_date, "2026-11-30");
  assert.equal(ranges[1].args.p_start_date, "2026-12-07");
});

test("sair do módulo impede publicação tardia e notificações de uma consulta descartada", async () => {
  for (const shouldFail of [false, true]) {
    const requests = [];
    const { hooks, root, api, messages } = setup({ rpc(name) { const request = deferred(); requests.push({ name, ...request }); return request.promise; } });
    const loading = hooks.openBonus("store-a");
    api.deactivate();
    const closedHTML = root.innerHTML;
    for (const request of requests) {
      if (shouldFail && request.name === "lc_list_prospections") request.reject(new Error("Resposta antiga"));
      else request.resolve(request.name === "lc_list_prospections" ? [prospect()] : [purchase()]);
    }
    await loading;
    assert.equal(root.innerHTML, closedHTML);
    assert.equal(hooks.snapshot().bonusPurchases.length, 0);
    assert.equal(messages.length, 0);
  }
});

test("trocar o contexto da sessão durante a consulta não publica dados nem erros antigos", async () => {
  for (const sameBridge of [false, true]) {
    const requests = [];
    const { hooks, root, bridge, messages } = setup({ rpc(name) { const request = deferred(); requests.push({ name, ...request }); return request.promise; } });
    const loading = hooks.openBonus("store-a");
    const before = hooks.snapshot();
    if (sameBridge) bridge.profile.sessionToken = "session-b";
    else hooks.replaceBridge({ ...bridge, profile: { ...bridge.profile, sessionToken: "session-b" } });
    const beforeHTML = root.innerHTML;
    for (const request of requests) request.resolve(request.name === "lc_list_prospections" ? [prospect()] : [purchase()]);
    await loading;
    assert.equal(hooks.snapshot().prospects, before.prospects);
    assert.equal(hooks.snapshot().bonusPurchases, before.bonusPurchases);
    assert.equal(root.innerHTML, beforeHTML);
    assert.equal(messages.length, 0);
  }
});

test("fechar a conferência durante o carregamento impede que a resposta reabra o modal", async () => {
  const requests = [];
  const { hooks, root } = setup({ rpc(name) { const request = deferred(); requests.push({ name, ...request }); return request.promise; } });
  const before = hooks.snapshot();
  const loading = hooks.openBonus("store-a");
  hooks.closeDialogs();
  assert.equal(root.innerHTML, "");
  for (const request of requests) request.resolve(request.name === "lc_list_prospections" ? [prospect()] : [purchase()]);
  await loading;
  assert.equal(root.innerHTML, "");
  assert.equal(hooks.snapshot().prospects, before.prospects);
  assert.equal(hooks.snapshot().bonusPurchases, before.bonusPurchases);
});

test("resposta incompleta não apaga caches nem transforma falha em atividades zeradas", async () => {
  for (const malformedName of ["lc_list_prospections", "lc_list_prospection_bonus_purchases"]) {
    const { hooks, root, messages } = setup({
      cachedProspects: [prospect({ id: "old-prospect" })],
      cachedPurchases: [purchase({ prospection_id: "old-purchase" })],
      rpc: async (name) => name === malformedName ? {} : name === "lc_list_prospections" ? [prospect()] : [purchase()],
    });
    const before = hooks.snapshot();
    await hooks.openBonus("store-a");
    assert.equal(hooks.snapshot().prospects, before.prospects);
    assert.equal(hooks.snapshot().bonusPurchases, before.bonusPurchases);
    assert.equal(messages.length, 1);
    assert.match(root.innerHTML, /Tentar novamente/);
    assert.doesNotMatch(root.innerHTML, /prospection-performance-table/);
  }
});

test("atribuição histórica da compra preserva o prospector e não move criações ou retornos de outro responsável", async () => {
  const current = prospect({ professional_id: "bia", professional_name: "Bia", created_at: "2026-12-01T12:00:00-03:00" });
  const { hooks } = setup({ rpc: async (name) => name === "lc_list_prospections" ? [current] : [purchase()] });
  await hooks.openBonus("store-a");
  assert.deepEqual(Array.from(hooks.bonusEventRows(["store-a"], "createdAt"), (row) => row.professionalId), ["bia"]);
  assert.deepEqual(Array.from(hooks.bonusEventRows(["store-a"], "returnedAt"), (row) => row.professionalId), ["bia"]);
  assert.deepEqual(Array.from(hooks.bonusRows(["store-a"]), (row) => row.professionalId), ["ana"]);
  hooks.setProfessional("ana");
  assert.equal(hooks.bonusEventRows(["store-a"], "createdAt").length, 0);
  assert.equal(hooks.bonusEventRows(["store-a"], "returnedAt").length, 0);
  assert.equal(hooks.bonusRows(["store-a"]).length, 1);
  hooks.setProfessional("bia");
  assert.equal(hooks.bonusEventRows(["store-a"], "createdAt").length, 1);
  assert.equal(hooks.bonusEventRows(["store-a"], "returnedAt").length, 1);
  assert.equal(hooks.bonusRows(["store-a"]).length, 0);
});

test("compra histórica sem data de retorno não fabrica retorno a partir da compra", async () => {
  const { hooks } = setup({ rpc: async (name) => name === "lc_list_prospections" ? [prospect({ returned_at: null })] : [purchase()] });
  await hooks.openBonus("store-a");
  assert.equal(hooks.bonusEventRows(["store-a"], "returnedAt").length, 0);
  assert.equal(hooks.bonusRows(["store-a"]).length, 1);
});

test("bônus usa os dias de São Paulo inclusive quando o navegador está em UTC", () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    const times = ["2026-11-30T02:59:59Z", "2026-11-30T03:00:00Z", "2026-12-01T02:59:59Z", "2026-12-01T03:00:00Z"];
    const { hooks } = setup({
      cachedProspects: times.map((time, index) => prospect({ id: String(index), created_at: time, returned_at: time })),
      cachedPurchases: times.map((time, index) => purchase({ prospection_id: String(index), purchased_at: time })),
    });
    hooks.setRange("2026-11-30", "2026-11-30");
    assert.deepEqual(recordIds(hooks.bonusEventRows(["store-a"], "createdAt")), ["1", "2"]);
    assert.deepEqual(recordIds(hooks.bonusEventRows(["store-a"], "returnedAt")), ["1", "2"]);
    assert.deepEqual(recordIds(hooks.bonusRows(["store-a"])), ["1", "2"]);
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});

test("responsáveis legados homônimos de lojas diferentes conservam linhas separadas", () => {
  const { hooks } = setup({ cachedPurchases: [purchase({ professional_id: null }), purchase({ prospection_id: "other", store_id: "store-b", store_name: "Jardim", professional_id: null })] });
  const markup = hooks.bonusProfessionalPerformanceMarkup([], [], hooks.bonusRows(["store-a", "store-b"]));
  assert.equal((markup.match(/class="prospection-performance-row"/g) || []).length, 2);
});

test("cartão de compra com responsável histórico por nome respeita o motivo autoritativo do bônus", () => {
  const legacy = setup({ cachedPurchases: [purchase({ professional_id: null, professional_name: "Ana", bonus_credit_status: "below_minimum" })] });
  const legacyCard = legacy.hooks.bonusPurchaseListMarkup(legacy.hooks.bonusRows(["store-a"]));
  assert.match(legacyCard, /Abaixo do mínimo/);
  assert.doesNotMatch(legacyCard, /Prospecção sem responsável/);
  const missing = setup({ cachedPurchases: [purchase({ professional_id: null, professional_name: "Ana", bonus_credit_status: "missing_professional" })] });
  const missingCard = missing.hooks.bonusPurchaseListMarkup(missing.hooks.bonusRows(["store-a"]));
  assert.match(missingCard, /Prospecção sem responsável/);
  assert.doesNotMatch(missingCard, /Abaixo do mínimo/);
});
