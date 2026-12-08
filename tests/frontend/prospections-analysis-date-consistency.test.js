"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../../assets/js/prospections.js"), "utf8");
const marker = "  window.ProspectionsModule = {";

function setup() {
  const hooks = {};
  const owner = { isConnected: true, innerHTML: "", removeAttribute() {}, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, insertAdjacentHTML(_position, markup) { this.innerHTML += markup; } };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); } }
  vm.runInNewContext(source.replace(marker, `
    Object.assign(window.__testHooks, {
      analysisPeriodWindow, analysisRowsForContext, analysisTrendData, calendarMarkup,
      analysisExportRows, createAnalysisRecordFilters, filteredAnalysisRecords,
      moveAnalysisCalendar, embeddedAnalysisContext, currentAnalysisContext,
      selectAnalysisProfessional, openAnalysisRecordsDialog, closeAnalysisRecordsDialog,
      updateAnalysisRecordFilter, setEmbeddedAnalysisPeriod,
      configure(context) { bridge=context.bridge; analysisStoreId=context.storeId;
        analysisStartDate=context.startDate; analysisEndDate=context.endDate;
        analysisPeriod=context.period; calendarDate=context.calendarDate;
        analysisProfessionalId=context.professionalId; analysisQueryFilters=context.queryFilters;
        prospects=context.prospects; professionals=context.professionals;
      },
    });
    ${marker}`), {
      Date: FixedDate, HTMLElement: class {},
      document: { querySelector(selector) { return selector === "#prospectionView" ? owner : null; }, addEventListener() {}, body: { classList: { contains() { return false; }, add() {}, remove() {} } } },
      window: { __testHooks: hooks, addEventListener() {} }, requestAnimationFrame(callback) { callback(); },
    });
  const state = { root: owner, storeId: "store-1", store: { id: "store-1", name: "Centro" },
    bridge: { profile: { role: "store", storeId: "store-1" }, stores: [{ id: "store-1", name: "Centro" }], notify() {} },
    period: "monthly", startDate: "2026-12-01", endDate: "2026-12-08", calendarDate: new Date(2026, 11, 8, 12),
    professionalId: "all", queryFilters: { search: "", tag: "all", probability: "all", returned: "all", purchased: "all" },
    prospects: [], professionals: [{ id: "ana", storeId: "store-1", name: "Ana", active: true }], settings: [], tags: [], recordFilters: null,
  };
  return { hooks, state, context: () => hooks.embeddedAnalysisContext(state) };
}

function record(id, createdAt, overrides = {}) {
  return { id, name: id, storeId: "store-1", professionalId: "ana", professionalName: "Ana", createdAt,
    returnedAt: "2026-12-20T14:00:00Z", purchasedAt: "2026-12-20T15:00:00Z", probability: "green", tagValues: [], phone: "", cpf: "", notes: "", ...overrides };
}

const ids = (rows) => Array.from(rows, (row) => row.id);
const totals = (data) => Array.from(data.series, (series) => series.values.reduce((sum, value) => sum + value, 0));

test("setas selecionam o mês completo e sincronizam coorte, gráfico, lista e exportação nas duas variantes", () => {
  for (const embedded of [true, false]) {
    const { hooks, state, context } = setup();
    state.prospects = [record("oct", "2026-10-15T12:00:00-03:00"), record("nov", "2026-11-30T23:59:59-03:00"), record("dec", "2026-12-08T12:00:00-03:00")];
    hooks.configure(state);
    const scope = () => embedded ? context() : hooks.currentAnalysisContext();
    hooks.moveAnalysisCalendar(scope(), -1);
    assert.equal(scope().startDate, "2026-11-01");
    assert.equal(scope().endDate, "2026-11-30");
    assert.deepEqual(ids(hooks.analysisRowsForContext(scope())), ["nov"]);
    assert.deepEqual(totals(hooks.analysisTrendData("store-1", scope())), [1, 1, 1]);
    assert.deepEqual(ids(hooks.filteredAnalysisRecords(scope(), hooks.createAnalysisRecordFilters())), ["nov"]);
    assert.equal(hooks.analysisExportRows(scope())[1][1], "nov");
    hooks.moveAnalysisCalendar(scope(), -1);
    assert.equal(scope().startDate, "2026-10-01");
    assert.equal(scope().endDate, "2026-10-31");
    assert.deepEqual(ids(hooks.analysisRowsForContext(scope())), ["oct"]);
  }
});

test("monthly lê as datas aplicadas de novembro em vez do relógio atual de dezembro", () => {
  const { hooks, state, context } = setup();
  state.startDate = "2026-11-01";
  state.endDate = "2026-11-30";
  const window = hooks.analysisPeriodWindow("monthly", context());
  assert.equal(window.start.toISOString(), "2026-11-01T03:00:00.000Z");
  assert.equal(window.end.toISOString(), "2026-12-01T03:00:00.000Z");
  hooks.setEmbeddedAnalysisPeriod(state, "yearly");
  assert.equal(state.startDate, "2026-01-01");
  assert.equal(state.endDate, "2026-12-31");
});

test("recorte personalizado inclui o último instante de São Paulo e exclui dias vizinhos em UTC e Tóquio", () => {
  const originalTZ = process.env.TZ;
  try {
    for (const timezone of ["UTC", "Asia/Tokyo"]) {
      process.env.TZ = timezone;
      const { hooks, state, context } = setup();
      Object.assign(state, { period: "custom", startDate: "2026-11-10", endDate: "2026-11-18", calendarDate: new Date(2026, 10, 10, 12), professionalId: "ana" });
      state.prospects = [
        record("before", "2026-11-10T02:59:59.999Z"), record("first", "2026-11-10T03:00:00Z"),
        record("last", "2026-11-19T02:59:59.999Z"), record("after", "2026-11-19T03:00:00Z"),
        record("other-store", "2026-11-15T12:00:00Z", { storeId: "store-2" }),
        record("other-seller", "2026-11-15T12:00:00Z", { professionalId: "bia" }),
      ];
      assert.deepEqual(ids(hooks.analysisRowsForContext(context())), ["first", "last"], timezone);
      assert.deepEqual(totals(hooks.analysisTrendData("store-1", context())), [2, 2, 2], timezone);
      assert.deepEqual(Array.from(hooks.analysisExportRows(context()).slice(1), (row) => row[1]), ["first", "last"]);
      const calendar = hooks.calendarMarkup("store-1", context());
      assert.match(calendar, /data-analysis-calendar-date="2026-11-10" data-analysis-calendar-count="1"/);
      assert.match(calendar, /data-analysis-calendar-date="2026-11-18" data-analysis-calendar-count="1"/);
      assert.match(calendar, /is-outside-period[^>]+data-analysis-calendar-date="2026-11-19"/);
      assert.match(calendar, /Fora do período aplicado na análise/);
    }
  } finally {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  }
});

test("inspeção e fechamento da lista mantêm o mês selecionado e o responsável", () => {
  const { hooks, state, context } = setup();
  state.prospects = [record("nov", "2026-11-10T12:00:00-03:00")];
  hooks.moveAnalysisCalendar(context(), -1);
  hooks.selectAnalysisProfessional(context(), "ana");
  hooks.openAnalysisRecordsDialog(context(), "ana");
  assert.deepEqual(ids(hooks.filteredAnalysisRecords(context(), state.recordFilters)), ["nov"]);
  hooks.closeAnalysisRecordsDialog(context());
  assert.equal(state.startDate, "2026-11-01");
  assert.equal(state.endDate, "2026-11-30");
  assert.equal(state.professionalId, "ana");
});

test("atalho de datas na lista atualiza o período da análise sem produzir um segundo calendário", () => {
  const { hooks, state, context } = setup();
  state.prospects = [record("nov", "2026-11-10T12:00:00-03:00"), record("dec", "2026-12-08T12:00:00-03:00")];
  hooks.openAnalysisRecordsDialog(context(), "all");
  hooks.updateAnalysisRecordFilter(context(), { name: "period", value: "lastMonth" });
  assert.equal(state.startDate, "2026-11-01");
  assert.equal(state.endDate, "2026-11-30");
  assert.equal(state.recordFilters.period, "current");
  assert.deepEqual(ids(hooks.analysisRowsForContext(context())), ["nov"]);
  assert.deepEqual(ids(hooks.filteredAnalysisRecords(context(), state.recordFilters)), ["nov"]);
});
