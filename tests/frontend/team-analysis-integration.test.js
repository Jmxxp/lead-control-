"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../../assets/js/app.js"), "utf8");

function setup(names, dependencies) {
  const functions = names.map((name) => {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0);
    const remaining = source.slice(start);
    const next = remaining.slice(1).search(/^(?:async )?function \w+\(/m);
    return next < 0 ? remaining : remaining.slice(0, next + 1);
  });
  return vm.runInNewContext(`${functions.join("\n")}\nthis`, dependencies);
}

test("entrada em Análises abre visão geral e mês atual sem redefinir uma inspeção em andamento", () => {
  const resets = [];
  const context = setup(["setCompanyWorkspaceSection"], {
    currentProfile: { role: "admin" }, activeTechnicianContext: null,
    companyWorkspaceSection: "clients", analysisScope: "store",
    closeAllAccountCreationModals() {}, closeStoreAccessModal() {}, renderAll() {},
    clearAnalyticsFilters: (options) => resets.push(options),
  });
  context.setCompanyWorkspaceSection("analytics");
  assert.equal(context.analysisScope, "team");
  assert.equal(resets.length, 1);
  assert.equal(resets[0].defaultMonth, true);
  context.analysisScope = "store";
  context.setCompanyWorkspaceSection("analytics");
  assert.equal(context.analysisScope, "store");
  assert.equal(resets.length, 1, "navegar na análise existente preserva o período escolhido");
  context.setCompanyWorkspaceSection("clients");
  context.setCompanyWorkspaceSection("analytics");
  assert.equal(resets.length, 2);
  assert.equal(context.analysisScope, "team");
});

test("período inicial de Leads é o mês de calendário até hoje, incluindo passagem do ano", () => {
  for (const now of ["2026-12-08T12:00:00", "2027-01-01T12:00:00"]) {
    const base = new Date(now);
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [base.getTime()])); } }
    const filters = Object.fromEntries([
      "analyticsChannelFilter", "analyticsCampaignFilter", "analyticsConclusionFilter", "analyticsLifecycleFilter",
      "analyticsQualifiedFilter", "analyticsVisitedFilter", "analyticsScheduledFilter", "analyticsBoughtFilter", "analyticsOwnerFilter",
      "analyticsSingleDate", "analyticsStartDate", "analyticsEndDate",
    ].map((key) => [key, { value: "old" }]));
    const buttons = ["single", "range"].map((mode) => ({ dataset: { analyticsDateMode: mode }, classList: { toggle(_name, active) { this.active = active; } } }));
    const context = setup(["clearAnalyticsFilters", "getLeadPeriodDateRange"], {
      ...filters, Date: Clock,
      analyticsCustomFilters: { querySelectorAll: () => [] },
      analyticsDateModeButtons: buttons,
      analyticsSingleDateField: {}, analyticsRangeDateFields: [{}], analyticsQuickRangeField: {},
      toLocalDateInput: (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
    });
    context.clearAnalyticsFilters({ defaultMonth: true });
    assert.equal(context.analyticsStartDate.value, now.slice(0, 7) + "-01");
    assert.equal(context.analyticsEndDate.value, now.slice(0, 10));
    assert.equal(buttons[1].classList.active, true);
    assert.equal(context.analyticsOwnerFilter.value, "");
  }
});

test("visão geral recebe todas as lojas autorizadas com Atendimentos e é destruída ao sair", () => {
  const calls = [];
  const root = {};
  const rpc = () => {};
  const context = setup(["renderTeamAnalysis"], {
    teamAnalyticsPanel: root,
    currentProfile: { id: "admin", sessionToken: "session-a" },
    getDashboardStores: () => [{ id: "a", attendanceEnabled: true }, { id: "b", attendanceEnabled: true }, { id: "disabled", attendanceEnabled: false }],
    getAnalysisContextStores: () => { throw Error("seleção móvel de agência não pode limitar Todas as lojas"); },
    isStoreModuleEnabled: (store) => store.attendanceEnabled,
    authenticatedRpc: rpc, showAppNotification() {},
    window: { TeamAnalysisModule: { mount: (args) => calls.push(args), destroy: (element) => calls.push(element) } },
  });
  context.renderTeamAnalysis(true);
  assert.equal(root.hidden, false);
  assert.deepEqual(Array.from(calls[0].stores, (store) => store.id), ["a", "b"]);
  assert.equal(calls[0].rpc, rpc);
  assert.notEqual(calls[0].profile, context.currentProfile, "o módulo recebe uma cópia da sessão");
  context.renderTeamAnalysis(false);
  assert.equal(root.hidden, true);
  assert.equal(calls[1], root);
});

test("a troca para visão geral não invade a análise fixa de um cliente", () => {
  let fixed = true;
  let rendered = 0;
  const context = setup(["setAnalysisScope"], {
    currentProfile: { role: "admin" }, analysisScope: "store",
    isManagedClientWorkspace: () => fixed,
    clearAnalyticsFilters() {}, setAnalyticsClientDropdown() {}, renderAll: () => rendered++,
  });
  context.setAnalysisScope("team");
  assert.equal(context.analysisScope, "store");
  assert.equal(rendered, 0);
  fixed = false;
  context.setAnalysisScope("team");
  assert.equal(context.analysisScope, "team");
  assert.equal(rendered, 1);
});
