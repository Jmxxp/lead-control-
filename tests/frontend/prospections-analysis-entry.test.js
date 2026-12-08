"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../../assets/js/prospections.js"), "utf8");
const marker = "  window.ProspectionsModule = {";

function setup() {
  const hooks = {};
  const listeners = {};
  const root = {
    addEventListener(name, callback) { listeners[name] = callback; },
    querySelector() { return null; }, querySelectorAll() { return []; }, insertAdjacentHTML() {},
  };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [2026, 11, 8, 12])); } }
  vm.runInNewContext(source.replace(marker, `
    Object.assign(window.__testHooks, {
      openAnalysis, currentAnalysisContext, analysisRowsForContext, applyAnalysisFilters,
      setAnalysisPeriod, selectAnalysisProfessional, applyDateShortcut,
      openAnalysisRecordsDialog, closeAnalysisRecordsDialog, closeDialogs,
      configure(bridgeValue) { bridge = bridgeValue; selectedStoreId = "store-1";
        prospects = [
          {id:"old-ana",storeId:"store-1",professionalId:"ana",professionalName:"Ana",name:"Contato QA",tagValues:[],createdAt:new Date(2026,10,10,12).toISOString()},
          {id:"old-bia",storeId:"store-1",professionalId:"bia",professionalName:"Bia",name:"Contato QA",tagValues:[],createdAt:new Date(2026,10,20,12).toISOString()},
          {id:"current",storeId:"store-1",professionalId:"ana",professionalName:"Ana",name:"Atual",tagValues:[],createdAt:new Date(2026,11,8,12).toISOString()}
        ];
        professionals = [{id:"ana",storeId:"store-1",name:"Ana",active:true},{id:"bia",storeId:"store-1",name:"Bia",active:true}];
      },
    });
    ${marker}`), {
      Date: FixedDate, HTMLElement: class {},
      FormData: class { constructor(values) { return new Map(Object.entries(values)); } },
      requestAnimationFrame(callback) { callback(); },
      document: { querySelector(selector) { return selector === "#prospectionView" ? root : null; }, addEventListener() {}, body: { classList: { contains() { return false; }, add() {}, remove() {} } } },
      window: { __testHooks: hooks, addEventListener() {} },
    });
  hooks.configure({ profile: { role: "admin" }, stores: [{ id: "store-1", name: "Centro" }, { id: "store-2", name: "Jardim" }], notify() {} });
  const context = () => hooks.currentAnalysisContext();
  const applyNovember = () => hooks.applyAnalysisFilters({ storeId: "store-1", startDate: "2026-11-01", endDate: "2026-11-30", professionalId: "ana", search: "contato" });
  return { hooks, listeners, context, applyNovember };
}

test("cada entrada externa restaura o mês atual, inclusive ao reabrir a mesma loja", () => {
  const { hooks, context, applyNovember } = setup();
  hooks.openAnalysis("store-1");
  applyNovember();
  assert.equal(context().period, "custom");
  hooks.closeDialogs();
  hooks.openAnalysis("store-1");
  assert.equal(context().period, "monthly");
  assert.equal(context().startDate, "2026-12-01");
  assert.equal(context().endDate, "2026-12-08");
  assert.equal(context().professionalId, "all");
  assert.equal(context().queryFilters.search, "");
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["current"]);
  hooks.openAnalysis("store-2");
  assert.equal(context().storeId, "store-2");
  assert.equal(context().period, "monthly");
});

test("inspecionar vendedor e registros preserva o intervalo; a seta seleciona o próximo mês completo", async () => {
  const { hooks, listeners, context, applyNovember } = setup();
  hooks.openAnalysis("store-1");
  applyNovember();
  hooks.selectAnalysisProfessional(context(), "bia");
  assert.equal(context().period, "custom");
  assert.equal(context().professionalId, "bia");
  assert.equal(context().queryFilters.search, "contato");
  assert.deepEqual(Array.from(hooks.analysisRowsForContext(context()), (row) => row.id), ["old-bia"]);
  hooks.openAnalysisRecordsDialog(context(), "bia");
  hooks.closeAnalysisRecordsDialog(context());
  assert.equal(context().startDate, "2026-11-01");
  assert.equal(context().endDate, "2026-11-30");
  const button = { dataset: { prospectionAction: "calendar-next" } };
  await listeners.click({ target: { closest() { return button; } } });
  assert.equal(context().startDate, "2026-12-01");
  assert.equal(context().endDate, "2026-12-31");
  assert.equal(context().professionalId, "bia");
  assert.equal(context().calendarDate.getMonth(), 11);
});

test("períodos rápidos e atalhos não descartam os parâmetros da análise em andamento", () => {
  const { hooks, context, applyNovember } = setup();
  hooks.openAnalysis("store-1");
  applyNovember();
  hooks.setAnalysisPeriod("weekly");
  assert.equal(context().period, "weekly");
  assert.equal(context().professionalId, "ana");
  assert.equal(context().queryFilters.search, "contato");
  hooks.applyDateShortcut("analysis", "last-month");
  assert.equal(context().period, "custom");
  assert.equal(context().startDate, "2026-11-01");
  assert.equal(context().endDate, "2026-11-30");
  assert.equal(context().professionalId, "ana");
});
