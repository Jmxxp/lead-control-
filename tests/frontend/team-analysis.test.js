"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../../assets/js/team-analysis.js"), "utf8");
const marker = "  window.TeamAnalysisModule = { mount, destroy };";
const stores = [{ id: "store-a", name: "Centro" }, { id: "store-b", name: "Jardim" }];
const profile = { id: "admin", role: "admin", sessionToken: "session-a" };

function person(overrides = {}) {
  return { store_id: "store-a", professional_id: "ana-1", name: "Ana", total: 2, purchases: 1, budgets: 1, other: 0, revenue: 1000, service_value: 500, ...overrides };
}

function payload(people = [person()], scope = stores) {
  return { stores: scope, professionals: people, metrics: {
    total: people.reduce((sum, row) => sum + Number(row.total), 0),
    purchases: people.reduce((sum, row) => sum + Number(row.purchases), 0),
    revenue: people.reduce((sum, row) => sum + Number(row.revenue), 0),
    service_value: people.reduce((sum, row) => sum + Number(row.service_value), 0),
  } };
}

function setup() {
  const hooks = {};
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); } }
  const window = { __testHooks: hooks };
  vm.runInNewContext(source.replace(marker, `Object.assign(window.__testHooks, { periodRange, validDateRange, normalizePayload, identityFor, aggregate, filteredRows, stateFor: (root) => states.get(root) });\n${marker}`), {
    Date: FixedDate, window,
    FormData: class { constructor(values) { return new Map(Object.entries(values)); } },
    document: { querySelector() { return null; } },
  });
  const listeners = {};
  const classes = new Set();
  const root = { innerHTML: "", isConnected: true, hidden: true,
    classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
    addEventListener(event, handler) { listeners[event] = handler; },
    removeEventListener(event, handler) { if (listeners[event] === handler) delete listeners[event]; },
    setAttribute() {}, removeAttribute() {}, querySelector() { return null; },
    replaceChildren() { this.innerHTML = ""; },
  };
  return { hooks, api: window.TeamAnalysisModule, root, listeners };
}

function click(listeners, action, key = null) {
  listeners.click({ target: { closest(selector) {
    if (selector === "[data-team-professional-key]" && key) return { dataset: { teamProfessionalKey: key } };
    if (selector === "[data-team-action]" && action) return { dataset: { teamAction: action } };
    return null;
  } } });
}

test("entrada usa mês atual e montagem repetida preserva o estado sem novos RPCs", async () => {
  const { api, root, hooks, listeners } = setup();
  const calls = [];
  const rpc = async (name, args) => { calls.push({ name, args }); return payload(); };
  assert.equal((await api.mount({ root, profile, stores, rpc })).status, "ready");
  assert.equal(calls[0].args.p_start_date, "2026-12-01");
  assert.equal(calls[0].args.p_end_date, "2026-12-08");
  listeners.input({ target: { name: "search", value: "Ana" } });
  listeners.change({ target: { name: "sort", value: "name" } });
  await api.mount({ root, profile, stores: [...stores].reverse(), rpc });
  assert.equal(calls.length, 1);
  assert.equal(hooks.stateFor(root).search, "Ana");
  assert.equal(hooks.stateFor(root).sort, "name");
  assert.equal(root.hidden, true);
});

test("valores financeiros usam somas e médias ponderadas, incluindo funcionários sem atividade", () => {
  const { hooks } = setup();
  const people = [person(), person({ professional_id: "ana-2", total: 3, purchases: 2, budgets: 0, other: 1, revenue: 600, service_value: 900 }), person({ store_id: "store-b", professional_id: "ana-1", total: 1, purchases: 1, budgets: 0, revenue: 200, service_value: 100 }), person({ professional_id: "zero", name: "Sem atividade", total: 0, purchases: 0, budgets: 0, other: 0, revenue: 0, service_value: 0 })];
  const rows = hooks.normalizePayload(payload(people), stores);
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((row) => row.key)).size, 4);
  const metrics = hooks.aggregate(rows);
  assert.equal(metrics.total, 6);
  assert.equal(metrics.purchases, 4);
  assert.equal(metrics.revenue, 1800);
  assert.equal(metrics.serviceValue, 1500);
  assert.equal(metrics.averageServiceValue, 250);
  assert.equal(metrics.ticket, 450);
});

test("homônimos são separados por loja e ID e nomes legados permanecem exatos", () => {
  const { hooks } = setup();
  const rows = [
    { storeId: "a", professionalId: "id-1", name: "Ana" },
    { storeId: "a", professionalId: "id-2", name: "Ana" },
    { storeId: "b", professionalId: "id-1", name: "Ana" },
    { storeId: "a", professionalId: "", name: "Ana" },
    { storeId: "a", professionalId: "", name: "ANA" },
  ];
  assert.equal(new Set(rows.map(hooks.identityFor)).size, 5);
});

test("inspeção individual e retorno preservam busca, loja, ordenação e datas", async () => {
  const { api, root, hooks, listeners } = setup();
  await api.mount({ root, profile, stores, rpc: async () => payload() });
  listeners.input({ target: { name: "search", value: "ana" } });
  listeners.change({ target: { name: "storeId", value: "store-a" } });
  listeners.change({ target: { name: "sort", value: "total" } });
  const state = hooks.stateFor(root);
  click(listeners, null, state.rows[0].key);
  assert.ok(state.selectedKey);
  assert.match(root.innerHTML, /Valores exclusivos de Ana, na Centro/);
  click(listeners, "all");
  assert.equal(state.selectedKey, "");
  assert.equal(state.search, "ana");
  assert.equal(state.storeId, "store-a");
  assert.equal(state.sort, "total");
  assert.equal(state.startDate, "2026-12-01");
});

test("loja e busca mudam o conjunto sem consultar ou misturar clientes", async () => {
  const { api, root, hooks, listeners } = setup();
  let calls = 0;
  const people = [person(), person({ store_id: "store-b", professional_id: "bia", name: "Bianca" })];
  await api.mount({ root, profile, stores, rpc: async () => { calls += 1; return payload(people); } });
  listeners.change({ target: { name: "storeId", value: "store-b" } });
  assert.equal(hooks.filteredRows(hooks.stateFor(root))[0].professionalId, "bia");
  listeners.input({ target: { name: "search", value: "ana" } });
  assert.equal(hooks.filteredRows(hooks.stateFor(root)).length, 0);
  assert.equal(calls, 1);
});

test("respostas de lojas ausentes, extras, totais divergentes ou linhas duplicadas são rejeitadas", () => {
  const { hooks } = setup();
  assert.throws(() => hooks.normalizePayload(payload([person()], [stores[0]]), stores), /algumas lojas/);
  assert.throws(() => hooks.normalizePayload(payload([person({ store_id: "foreign" })]), stores), /fora das lojas/);
  assert.throws(() => hooks.normalizePayload(payload([person()], [...stores, { id: "foreign" }]), stores), /fora do acesso/);
  const inconsistent = payload(); inconsistent.metrics.revenue += 100;
  assert.throws(() => hooks.normalizePayload(inconsistent, stores), /não estão completos/);
  assert.throws(() => hooks.normalizePayload(payload([person(), person()]), stores), /duplicados/);
  assert.throws(() => hooks.normalizePayload({ stores, professionals: [person()], metrics: {} }, stores), /incompleta/);
});

test("falha da API fica explícita e Tentar novamente recupera a análise", async () => {
  const { api, root, hooks, listeners } = setup();
  let calls = 0;
  const result = await api.mount({ root, profile, stores, rpc: async () => { calls += 1; if (calls === 1) throw new Error("network"); return payload(); } });
  assert.equal(result.status, "error");
  assert.match(root.innerHTML, /Tentar novamente/);
  assert.match(root.innerHTML, /Não foi possível carregar a análise completa/);
  click(listeners, "retry");
  assert.equal((await hooks.stateFor(root).promise).status, "ready");
  assert.equal(calls, 2);
  assert.equal(hooks.stateFor(root).rows.length, 1);
});

test("destruir invalida respostas pendentes e a próxima entrada volta ao mês atual", async () => {
  const { api, root, hooks, listeners } = setup();
  let finish;
  const pending = api.mount({ root, profile, stores, rpc: () => new Promise((resolve) => { finish = resolve; }) });
  api.destroy(root);
  finish(payload());
  assert.equal((await pending).status, "superseded");
  assert.equal(root.innerHTML, "");
  assert.equal(Object.keys(listeners).length, 0);
  await api.mount({ root, profile, stores, rpc: async () => payload() });
  assert.equal(hooks.stateFor(root).period, "month");
  assert.equal(hooks.stateFor(root).search, "");
});

test("troca de sessão não permite que a resposta antiga sobrescreva a nova", async () => {
  const { api, root, hooks } = setup();
  const resolvers = [];
  const rpc = () => new Promise((resolve) => resolvers.push(resolve));
  const first = api.mount({ root, profile, stores, rpc });
  const second = api.mount({ root, profile: { ...profile, sessionToken: "session-b" }, stores, rpc });
  resolvers[1](payload([person({ name: "Nova sessão" })]));
  assert.equal((await second).status, "ready");
  resolvers[0](payload([person({ name: "Sessão antiga" })]));
  assert.equal((await first).status, "superseded");
  assert.equal(hooks.stateFor(root).rows[0].name, "Nova sessão");
});

test("conta de loja restringe o RPC ao próprio cliente", async () => {
  const { api, root } = setup();
  let args;
  await api.mount({ root, profile: { id: "store-user", role: "store", storeId: "store-a" }, stores,
    rpc: async (name, parameters) => { args = parameters; return payload([person()], [stores[0]]); } });
  assert.deepEqual(Array.from(args.p_store_ids), ["store-a"]);
});

test("datas inválidas não disparam requisição e intervalos antigos válidos são aplicados", async () => {
  const { api, root, hooks, listeners } = setup();
  const calls = [];
  await api.mount({ root, profile, stores, rpc: async (name, args) => { calls.push(args); return payload(); } });
  const submit = (values) => listeners.submit({ preventDefault() {}, target: { ...values, matches() { return true; }, querySelector() { return null; } } });
  submit({ startDate: "2026-02-30", endDate: "2026-12-08" });
  assert.equal(calls.length, 1);
  assert.equal(hooks.stateFor(root).startDate, "2026-12-01");
  submit({ period: "custom", startDate: "2026-11-01", endDate: "2026-11-30" });
  await hooks.stateFor(root).promise;
  assert.equal(calls[1].p_start_date, "2026-11-01");
  assert.equal(calls[1].p_end_date, "2026-11-30");
});

test("períodos rápidos não descartam busca, ordenação nem funcionário selecionado", async () => {
  const { api, root, hooks, listeners } = setup();
  await api.mount({ root, profile, stores, rpc: async () => payload() });
  listeners.input({ target: { name: "search", value: "ana" } });
  const state = hooks.stateFor(root);
  click(listeners, null, state.rows[0].key);
  listeners.change({ target: { name: "period", value: "lastMonth" } });
  await state.promise;
  assert.equal(state.startDate, "2026-11-01");
  assert.equal(state.endDate, "2026-11-30");
  assert.equal(state.search, "ana");
  assert.ok(state.selectedKey);
});

test("escopo vazio e entrada inválida terminam sem rejeições não tratadas", async () => {
  const { api, root } = setup();
  assert.equal((await api.mount({ root: null })).status, "error");
  assert.equal((await api.mount({ root, stores })).status, "error");
  let calls = 0;
  assert.equal((await api.mount({ root, profile, stores: [], rpc: async () => { calls += 1; } })).status, "empty");
  assert.equal(calls, 0);
  assert.match(root.innerHTML, /Nenhuma loja disponível/);
});

test("recarregar preserva a abertura dos filtros e datas ainda não aplicadas", async () => {
  const { api, root, hooks, listeners } = setup();
  await api.mount({ root, profile, stores, rpc: async () => payload() });
  listeners.change({ target: { name: "startDate", value: "2026-11-01" } });
  listeners.change({ target: { name: "endDate", value: "2026-11-30" } });
  listeners.toggle({ target: { matches() { return true; }, open: false } });
  click(listeners, "refresh");
  const state = hooks.stateFor(root);
  await state.promise;
  assert.equal(state.filtersOpen, false);
  assert.equal(state.draftStartDate, "2026-11-01");
  assert.equal(state.draftEndDate, "2026-11-30");
  assert.equal(state.draftPeriod, "custom");
  assert.equal(state.startDate, "2026-12-01");
  assert.equal(state.endDate, "2026-12-08");
});

test("atalhos respeitam a virada do ano e semana começando na segunda", () => {
  const { hooks } = setup();
  const range = hooks.periodRange("lastMonth", new Date(2026, 0, 4, 12));
  assert.equal(range.startDate, "2025-12-01");
  assert.equal(range.endDate, "2025-12-31");
  const week = hooks.periodRange("week", new Date(2026, 0, 4, 12));
  assert.equal(week.startDate, "2025-12-29");
  assert.equal(week.endDate, "2026-01-04");
});

test("agência aparece no cabeçalho, filtro geral e escopo do ranking com nome escapado", async () => {
  const { api, root, hooks, listeners } = setup();
  await api.mount({ root, profile, stores, agencyId: "agency-a", agencyName: "Agência <Prime>", rpc: async () => payload() });
  assert.equal(hooks.stateFor(root).agencyId, "agency-a");
  assert.equal(hooks.stateFor(root).agencyName, "Agência <Prime>");
  assert.match(root.innerHTML, /Atendimentos • Agência &lt;Prime&gt;/);
  assert.match(root.innerHTML, /Todas as lojas da agência/);
  listeners.click({ target: { closest(selector) { return selector === "[data-team-view]" ? { dataset: { teamView: "stores" } } : null; } } });
  assert.match(root.innerHTML, /data-team-scope-focus>Agência &lt;Prime&gt;<\/h3>/);
  assert.doesNotMatch(root.innerHTML, /Todas as lojas selecionadas/);
});

test("trocar de agência invalida a carga antiga mesmo com as mesmas lojas compartilhadas", async () => {
  const { api, root, hooks } = setup();
  const pending = [];
  const rpc = () => new Promise((resolve) => pending.push(resolve));
  const first = api.mount({ root, profile, stores, agencyId: "agency-a", agencyName: "Prime", rpc });
  const second = api.mount({ root, profile, stores, agencyId: "agency-b", agencyName: "Horizonte", rpc });
  assert.equal(pending.length, 2);
  pending[1](payload([person({ name: "Equipe Horizonte" })]));
  assert.equal((await second).status, "ready");
  pending[0](payload([person({ name: "Equipe Prime" })]));
  assert.equal((await first).status, "superseded");
  assert.equal(hooks.stateFor(root).agencyId, "agency-b");
  assert.equal(hooks.stateFor(root).rows[0].name, "Equipe Horizonte");
});

test("atualizar o nome da mesma agência preserva os filtros e não recarrega os dados", async () => {
  const { api, root, hooks, listeners } = setup();
  let calls = 0;
  const rpc = async () => { calls += 1; return payload(); };
  await api.mount({ root, profile, stores, agencyId: "agency-a", agencyName: "Prime", rpc });
  listeners.input({ target: { name: "search", value: "ana" } });
  await api.mount({ root, profile, stores, agencyId: "agency-a", agencyName: "Agência Prime", rpc });
  assert.equal(calls, 1);
  assert.equal(hooks.stateFor(root).search, "ana");
  assert.match(root.innerHTML, /Atendimentos • Agência Prime/);
});
