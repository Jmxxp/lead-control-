"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/team-analysis.js"), "utf8");
const marker = "  window.TeamAnalysisModule = { mount, destroy };";
const profile = { id: "admin", role: "admin", sessionToken: "session-a" };
const stores = [
  { id: "store-a", name: "Centro" },
  { id: "store-b", name: "Jardim" },
  { id: "store-c", name: "Aurora" },
  { id: "store-d", name: "Vazia" },
];

function person(overrides = {}) {
  return {
    store_id: "store-a", professional_id: "ana", name: "Ana", total: 10,
    purchases: 2, budgets: 7, other: 1, revenue: 200, service_value: 200,
    ...overrides,
  };
}

function payload(people, scope = stores) {
  return { stores: scope, professionals: people, metrics: {
    total: people.reduce((sum, row) => sum + row.total, 0),
    purchases: people.reduce((sum, row) => sum + row.purchases, 0),
    revenue: people.reduce((sum, row) => sum + Math.round(row.revenue * 100), 0) / 100,
    service_value: people.reduce((sum, row) => sum + Math.round(row.service_value * 100), 0) / 100,
  } };
}

function setup() {
  assert.ok(source.includes(marker), "o ponto de exposição dos helpers deve continuar disponível");
  const hooks = {};
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); }
  }
  const window = { __testHooks: hooks };
  vm.runInNewContext(source.replace(marker, `Object.assign(window.__testHooks, { rankedStores, normalizePayload, stateFor: (root) => states.get(root) });\n${marker}`), {
    Date: FixedDate,
    window,
    FormData: class { constructor(values) { return new Map(Object.entries(values)); } },
    document: { querySelector() { return null; } },
  });
  const listeners = {};
  const root = {
    innerHTML: "", isConnected: true, hidden: false,
    classList: { add() {}, remove() {} },
    addEventListener(name, handler) { listeners[name] = handler; },
    removeEventListener(name, handler) { if (listeners[name] === handler) delete listeners[name]; },
    setAttribute() {}, removeAttribute() {}, querySelector() { return null; },
    replaceChildren() { this.innerHTML = ""; },
  };
  return { hooks, api: window.TeamAnalysisModule, root, listeners };
}

function makeState(hooks, people, overrides = {}, scope = stores) {
  return {
    stores: scope,
    rows: hooks.normalizePayload(payload(people, scope), scope),
    view: "stores", storeId: "", selectedKey: "", selectedStoreId: "",
    search: "", sort: "revenue", storeSearch: "", storeSort: "revenue",
    ...overrides,
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const ids = (rows) => Array.from(rows, (row) => row.id);

function activate(listeners, selector, dataset) {
  listeners.click({ target: { closest(candidate) {
    return candidate === selector ? { dataset } : null;
  } } });
}

function rankingPeople() {
  return [
    person(),
    person({ store_id: "store-b", professional_id: "bia", name: "Bianca", total: 4, purchases: 3, budgets: 1, other: 0, revenue: 100, service_value: 600 }),
    person({ store_id: "store-c", professional_id: "carla", name: "Carla", total: 6, purchases: 1, budgets: 4, other: 1, revenue: 400, service_value: 100 }),
  ];
}

test("ranking soma toda a equipe por loja e inclui lojas sem funcionários ou movimento", () => {
  const { hooks } = setup();
  const people = [
    person({ total: 2, purchases: 1, budgets: 1, other: 0, revenue: 1200.10, service_value: 750.10 }),
    person({ professional_id: "bia", name: "Bianca", total: 8, purchases: 1, budgets: 6, other: 1, revenue: 799.90, service_value: 1249.90 }),
    person({ professional_id: "zero", name: "Sem movimento", total: 0, purchases: 0, budgets: 0, other: 0, revenue: 0, service_value: 0 }),
    person({ store_id: "store-b", total: 0, purchases: 0, budgets: 0, other: 0, revenue: 0, service_value: 0 }),
  ];
  const state = makeState(hooks, people);
  const ranked = hooks.rankedStores(state);
  assert.equal(ranked.length, stores.length);
  const centro = ranked.find((row) => row.id === "store-a");
  assert.deepEqual(plain(centro), {
    id: "store-a", name: "Centro", total: 10, purchases: 2, budgets: 7, other: 1,
    revenue: 2000, serviceValue: 2000, averageServiceValue: 200, ticket: 1000,
    conversion: 20, rank: 1, employeeCount: 3,
  });
  assert.equal(ranked.find((row) => row.id === "store-b").employeeCount, 1);
  const empty = ranked.find((row) => row.id === "store-d");
  assert.deepEqual(plain(empty), {
    id: "store-d", name: "Vazia", total: 0, purchases: 0, budgets: 0, other: 0,
    revenue: 0, serviceValue: 0, averageServiceValue: 0, ticket: 0,
    conversion: 0, rank: 4, employeeCount: 0,
  });
});

test("conversão e médias vêm das somas e os valores monetários mantêm centavos", () => {
  const { hooks } = setup();
  const people = [
    person({ total: 1, purchases: 1, budgets: 0, other: 0, revenue: 0.10, service_value: 0.20 }),
    person({ professional_id: "outra", total: 9, purchases: 1, budgets: 7, other: 1, revenue: 0.20, service_value: 0.10 }),
  ];
  const [row] = hooks.rankedStores(makeState(hooks, people, { storeId: "store-a" }));
  assert.equal(row.revenue, 0.30);
  assert.equal(row.serviceValue, 0.30);
  assert.equal(row.averageServiceValue, 0.03);
  assert.equal(row.ticket, 0.15);
  assert.equal(row.conversion, 20);
  assert.equal(row.employeeCount, 2);
});

test("ordena lojas por cada indicador e numera a posição do conjunto exibido", () => {
  const { hooks } = setup();
  const state = makeState(hooks, rankingPeople());
  const expected = {
    revenue: ["store-c", "store-a", "store-b", "store-d"],
    total: ["store-a", "store-c", "store-b", "store-d"],
    purchases: ["store-b", "store-a", "store-c", "store-d"],
    conversion: ["store-b", "store-a", "store-c", "store-d"],
    service: ["store-b", "store-a", "store-c", "store-d"],
    name: ["store-c", "store-a", "store-b", "store-d"],
  };
  for (const [sort, order] of Object.entries(expected)) {
    const ranked = hooks.rankedStores({ ...state, storeSort: sort });
    assert.deepEqual(ids(ranked), order, sort);
    assert.deepEqual(Array.from(ranked, (row) => row.rank), [1, 2, 3, 4], sort);
  }
  const scoped = hooks.rankedStores({ ...state, storeId: "store-b" });
  assert.equal(scoped[0].rank, 1);
});

test("empates usam receita, nome pt-BR e ID sem depender da ordem da resposta", () => {
  const { hooks } = setup();
  const scope = [
    { id: "z", name: "Água" }, { id: "a", name: "Água" },
    { id: "y", name: "Água" }, { id: "beta", name: "Beta" },
  ];
  const people = scope.map((store) => person({ store_id: store.id, total: 4, purchases: 1, budgets: 3, other: 0, revenue: store.id === "beta" ? 200 : store.id === "y" ? 150 : 100 }));
  const state = makeState(hooks, people, { storeSort: "total" }, scope);
  const originalRows = state.rows.map((row) => row.key);
  const originalStores = state.stores.map((store) => store.id);
  Object.freeze(state.rows);
  Object.freeze(state.stores);
  assert.deepEqual(ids(hooks.rankedStores(state)), ["beta", "y", "a", "z"]);
  assert.deepEqual(ids(hooks.rankedStores({ ...state, storeSort: "name" })), ["a", "y", "z", "beta"]);
  assert.deepEqual(ids(hooks.rankedStores({ ...state, rows: [...state.rows].reverse(), stores: [...scope].reverse() })), ["beta", "y", "a", "z"]);
  assert.deepEqual(state.rows.map((row) => row.key), originalRows);
  assert.deepEqual(state.stores.map((store) => store.id), originalStores);
});

test("busca de lojas considera só o nome da loja e mantém o filtro compartilhado de loja", () => {
  const { hooks } = setup();
  const people = rankingPeople();
  people[0].name = "Jardim";
  const state = makeState(hooks, people, { search: "Ana", sort: "total", storeSearch: "jardim", storeSort: "revenue" });
  assert.deepEqual(ids(hooks.rankedStores(state)), ["store-b"]);
  assert.deepEqual(ids(hooks.rankedStores({ ...state, storeSearch: "", storeId: "store-c" })), ["store-c"]);
  assert.deepEqual(ids(hooks.rankedStores({ ...state, storeId: "store-c" })), []);
  assert.deepEqual(ids(hooks.rankedStores({ ...state, storeSearch: "Bianca" })), []);
  const accented = makeState(hooks, [person({ store_id: "agua" })], { storeSearch: "AGUA" }, [{ id: "agua", name: "Água" }]);
  assert.deepEqual(ids(hooks.rankedStores(accented)), ["agua"]);
});

test("ranking ignora inspeção individual e da loja e aceita o fallback dos filtros antigos", () => {
  const { hooks } = setup();
  const state = makeState(hooks, rankingPeople());
  const expected = plain(hooks.rankedStores(state));
  assert.deepEqual(plain(hooks.rankedStores({
    ...state, selectedKey: state.rows[0].key, selectedStoreId: "store-b",
    search: "ninguém", sort: "name",
  })), expected);
  const legacyState = { ...state, storeSearch: undefined, storeSort: undefined, search: "Jardim", sort: "total" };
  assert.deepEqual(ids(hooks.rankedStores(legacyState)), ["store-b"]);
  assert.equal(hooks.rankedStores(legacyState)[0].total, 4);
});

test("abrir loja, inspecionar funcionário e voltar preserva período e o ranking completo", async () => {
  const { api, root, hooks, listeners } = setup();
  let calls = 0;
  await api.mount({ root, profile, stores, rpc: async () => { calls += 1; return payload(rankingPeople()); } });
  const state = hooks.stateFor(root);
  listeners.change({ target: { name: "period", value: "lastMonth" } });
  await state.promise;
  activate(listeners, "[data-team-view]", { teamView: "stores" });
  const ranking = ids(hooks.rankedStores(state));
  assert.match(root.innerHTML, /data-team-store-id="store-b"/);
  activate(listeners, "[data-team-store-id]", { teamStoreId: "store-b" });
  assert.equal(state.view, "stores");
  assert.equal(state.selectedStoreId, "store-b");
  assert.equal(state.storeId, "");
  const personKey = state.rows.find((row) => row.storeId === "store-b").key;
  activate(listeners, "[data-team-professional-key]", { teamProfessionalKey: personKey });
  assert.equal(state.view, "stores");
  assert.equal(state.selectedStoreId, "store-b");
  assert.equal(state.selectedKey, personKey);
  assert.match(root.innerHTML, /Valores exclusivos de Bianca, na Jardim/);
  activate(listeners, "[data-team-action]", { teamAction: "all" });
  assert.equal(state.selectedKey, "");
  assert.equal(state.selectedStoreId, "store-b");
  activate(listeners, "[data-team-action]", { teamAction: "stores-all" });
  assert.equal(state.selectedKey, "");
  assert.equal(state.selectedStoreId, "");
  assert.equal(state.startDate, "2026-11-01");
  assert.equal(state.endDate, "2026-11-30");
  assert.deepEqual(ids(hooks.rankedStores(state)), ranking);
  assert.equal(calls, 2, "a navegação usa o mesmo recorte já carregado");
});

test("alternar lojas e funcionários mantém filtros independentes, datas e loja compartilhada", async () => {
  const { api, root, hooks, listeners } = setup();
  let calls = 0;
  await api.mount({ root, profile, stores, rpc: async () => { calls += 1; return payload(rankingPeople()); } });
  const state = hooks.stateFor(root);
  activate(listeners, "[data-team-view]", { teamView: "professionals" });
  listeners.input({ target: { name: "search", value: "Bianca" } });
  listeners.change({ target: { name: "sort", value: "name" } });
  listeners.change({ target: { name: "storeId", value: "store-b" } });
  activate(listeners, "[data-team-view]", { teamView: "stores" });
  listeners.input({ target: { name: "search", value: "Jardim" } });
  listeners.change({ target: { name: "sort", value: "conversion" } });
  activate(listeners, "[data-team-store-id]", { teamStoreId: "store-b" });
  activate(listeners, "[data-team-professional-key]", { teamProfessionalKey: state.rows.find((row) => row.storeId === "store-b").key });
  activate(listeners, "[data-team-view]", { teamView: "professionals" });
  assert.equal(state.selectedKey, "");
  assert.equal(state.selectedStoreId, "");
  assert.equal(state.search, "Bianca");
  assert.equal(state.sort, "name");
  assert.equal(state.storeId, "store-b");
  activate(listeners, "[data-team-view]", { teamView: "stores" });
  assert.equal(state.storeSearch, "Jardim");
  assert.equal(state.storeSort, "conversion");
  assert.deepEqual(ids(hooks.rankedStores(state)), ["store-b"]);
  assert.equal(state.startDate, "2026-12-01");
  assert.equal(state.endDate, "2026-12-08");
  assert.equal(calls, 1);
});
