"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/prospections.js"), "utf8");
const marker = "  window.ProspectionsModule = {";

function setup() {
  const hooks = {};
  const root = { addEventListener() {}, querySelector() { return null; } };
  const instrumented = source.replace(marker, `
    Object.assign(window.__testHooks, {
      createAnalysisQueryFilters, analysisRowsForContext, analysisOverviewMarkup,
      analysisProfessionalPanelMarkup, analysisTrendBuckets, analysisTrendMarkup,
      filteredAnalysisRecords, embeddedAnalysisContext, applyEmbeddedAnalysisFilters,
      selectAnalysisProfessional, clearAnalysisFilters, openAnalysisRecordsDialog,
    });
  ${marker}`);
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); }
  }
  vm.runInNewContext(instrumented, {
    Date: FixedDate,
    HTMLElement: class {},
    FormData: class { constructor(values) { return new Map(Object.entries(values)); } },
    requestAnimationFrame(callback) { callback(); },
    document: {
      querySelector(selector) { return selector === "#prospectionView" ? root : null; },
      addEventListener() {},
      body: { classList: { contains() { return false; }, add() {}, remove() {} } },
    },
    window: { __testHooks: hooks, addEventListener() {} },
  }, { filename: "prospections.js" });
  const messages = [];
  const mount = {
    isConnected: true,
    innerHTML: "",
    removeAttribute() {},
    querySelector() { return null; },
    insertAdjacentHTML(position, markup) { this.innerHTML += markup; },
  };
  const state = {
    root: mount, bridge: { notify(...args) { messages.push(args); } },
    storeId: "store-1", store: { id: "store-1", name: "Ótica Centro" },
    period: "custom", startDate: "2026-12-01", endDate: "2026-12-08",
    professionalId: "all", calendarDate: new Date(2026, 11, 8),
    queryFilters: hooks.createAnalysisQueryFilters(),
    prospects: [], settings: [], tags: [],
    professionals: [
      { id: "ana", storeId: "store-1", name: "Ana", active: true },
      { id: "bia", storeId: "store-1", name: "Bia", active: true },
    ],
  };
  return { hooks, state, messages, context: () => hooks.embeddedAnalysisContext(state) };
}

function record(id, overrides = {}) {
  return {
    id, storeId: "store-1", professionalId: "ana", professionalName: "Ana",
    name: "José", phone: "11999999999", cpf: "", notes: "", purchaseOrder: "",
    createdAt: new Date(2026, 11, 8, 12).toISOString(),
    probability: "green", tagValues: ["Indicação"], returnedAt: null, purchasedAt: null,
    ...overrides,
  };
}

test("selecionar um responsável filtra toda a análise e permite voltar a todos", () => {
  const { hooks, state, context } = setup();
  state.prospects = [record("ana"), record("bia", { professionalId: "bia", professionalName: "Bia" }), record("other", { storeId: "store-2" })];
  hooks.selectAnalysisProfessional(context(), "ana");
  assert.equal(state.professionalId, "ana");
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["ana"]);
  assert.match(state.root.innerHTML, /data-analysis-scope-focus>Ana<\/strong>/);
  assert.match(state.root.innerHTML, /data-professional-id="all"/);
  const panel = hooks.analysisProfessionalPanelMarkup("store-1", hooks.analysisRowsForContext(context()), context());
  assert.match(panel, /aria-pressed="true"/);
  assert.doesNotMatch(panel, />Bia<\/strong>/);
  hooks.selectAnalysisProfessional(context(), "all");
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["ana", "bia"]);
});

test("o resumo de hoje, semana, mês e ano respeita o responsável selecionado", () => {
  const { hooks, state, context } = setup();
  state.professionalId = "ana";
  state.prospects = [record("ana"), record("bia", { professionalId: "bia" }), record("other", { storeId: "store-2" })];
  const markup = hooks.analysisOverviewMarkup("store-1", context());
  assert.equal((markup.match(/<strong>1<\/strong>/g) || []).length, 4);
});

test("datas e parâmetros combinados mantêm o mesmo conjunto nas métricas e registros", () => {
  const { hooks, state, context } = setup();
  const at = (day, hour = 12) => new Date(2026, 11, day, hour).toISOString();
  state.prospects = [
    record("match", { createdAt: at(8, 23), purchasedAt: at(8), returnedAt: at(8) }),
    record("before", { createdAt: at(6), purchasedAt: at(8), returnedAt: at(8) }),
    record("after", { createdAt: at(9), purchasedAt: at(8), returnedAt: at(8) }),
    record("different-seller", { professionalId: "bia", purchasedAt: at(8), returnedAt: at(8) }),
    record("no-purchase", { returnedAt: at(8) }),
    record("different-tag", { tagValues: ["Rua"], purchasedAt: at(8), returnedAt: at(8) }),
    record("other-store", { storeId: "store-2", purchasedAt: at(8), returnedAt: at(8) }),
  ];
  hooks.applyEmbeddedAnalysisFilters(state, {
    startDate: "2026-12-07", endDate: "2026-12-08", professionalId: "ana",
    search: "jose", tag: "indicacao", probability: "green", returned: "yes", purchased: "yes",
  });
  const rows = hooks.analysisRowsForContext(context());
  assert.deepEqual(Array.from(rows, (row) => row.id), ["match"]);
  hooks.openAnalysisRecordsDialog(context(), state.professionalId);
  assert.equal(state.recordFilters.search, "jose");
  assert.equal(state.recordFilters.purchased, "yes");
  assert.deepEqual(Array.from(hooks.filteredAnalysisRecords(context(), state.recordFilters), (row) => row.id), ["match"]);
  assert.match(hooks.analysisTrendMarkup("store-1", context()), /Total 1 · pico 1/);
});

test("intervalos inválidos não alteram a seleção já aplicada", () => {
  const { hooks, state, messages } = setup();
  for (const dates of [
    { startDate: "2026-12-09", endDate: "2026-12-08" },
    { startDate: "2026-02-30", endDate: "2026-12-08" },
    { startDate: "", endDate: "2026-12-08" },
  ]) hooks.applyEmbeddedAnalysisFilters(state, { ...dates, professionalId: "bia" });
  assert.equal(state.professionalId, "all");
  assert.equal(state.startDate, "2026-12-01");
  assert.equal(messages.length, 3);
  assert.ok(messages.every((message) => message[1] === "error"));
});

test("trocar o intervalo para outro mês aceita as novas datas e atualiza os resultados", () => {
  const { hooks, state, context, messages } = setup();
  state.prospects = [
    record("november", { createdAt: new Date(2026, 10, 30, 23).toISOString() }),
    record("december"),
    record("january", { createdAt: new Date(2027, 0, 1, 12).toISOString() }),
  ];
  hooks.applyEmbeddedAnalysisFilters(state, { startDate: "2026-11-01", endDate: "2026-11-30", professionalId: "all" });
  assert.equal(state.startDate, "2026-11-01");
  assert.equal(state.endDate, "2026-11-30");
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["november"]);
  hooks.applyEmbeddedAnalysisFilters(state, { startDate: "2027-01-01", endDate: "2027-01-31", professionalId: "all" });
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["january"]);
  assert.equal(state.calendarDate.getFullYear(), 2027);
  assert.equal(state.calendarDate.getMonth(), 0);
  assert.equal(messages.length, 0);
});

test("gráficos personalizados preservam o fim dos intervalos maiores que 62 dias", () => {
  const { hooks, state, context } = setup();
  state.startDate = "2026-07-15";
  state.endDate = "2026-12-08";
  state.prospects = [record("last-month", { returnedAt: new Date(2026, 11, 20).toISOString(), purchasedAt: new Date(2026, 11, 20).toISOString() }), record("outside", { createdAt: new Date(2026, 6, 1).toISOString() })];
  const buckets = hooks.analysisTrendBuckets("custom", context());
  assert.equal(buckets.length, 6);
  assert.equal(buckets[0].start.getMonth(), 6);
  assert.equal(buckets[0].start.getDate(), 15);
  assert.equal(buckets.at(-1).start.getMonth(), 11);
  assert.equal(buckets.at(-1).end.getDate(), 9);
  const markup = hooks.analysisTrendMarkup("store-1", context());
  assert.match(markup, /Total 1 · pico 1/);
  assert.doesNotMatch(markup, /Total 2 ·/);
  // Retornos e compras são resultados da coorte criada no recorte, mesmo se
  // ocorreram depois: as três séries devem fechar com a mesma prospecção.
  assert.equal((markup.match(/Total 1 · pico 1/g) || []).length, 3);
});

test("responsáveis antigos identificados por nome e registros sem responsável permanecem filtráveis", () => {
  const { hooks, state, context } = setup();
  state.prospects = [record("legacy", { professionalId: null, professionalName: "João" }), record("unassigned", { professionalId: null, professionalName: "" })];
  state.professionalId = "name:joao";
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["legacy"]);
  state.professionalId = "name:sem responsavel";
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["unassigned"]);
});

test("limpar filtros restaura o mês atual e todos os responsáveis", () => {
  const { hooks, state, context } = setup();
  state.professionalId = "ana";
  state.queryFilters.search = "José";
  hooks.clearAnalysisFilters(context());
  assert.equal(state.period, "monthly");
  assert.equal(state.professionalId, "all");
  assert.equal(state.queryFilters.search, "");
  assert.equal(state.startDate, "2026-12-01");
  assert.equal(state.endDate, "2026-12-08");
});
