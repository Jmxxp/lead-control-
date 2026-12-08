"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../../assets/js/app.js"), "utf8");
const teamSource = readFileSync(require.resolve("../../assets/js/team-analysis.js"), "utf8");
const agencies = [
  { id: "agency-a", fullName: "Agência Aurora", username: "aurora" },
  { id: "agency-b", fullName: "", username: "jardim" },
];
const agencyStores = [
  { id: "a", name: "Centro", agencyIds: ["agency-a"], attendanceEnabled: true },
  { id: "b", name: "Jardim", agencyIds: ["agency-b"], attendanceEnabled: true },
  { id: "shared", name: "Compartilhada", agencyIds: ["agency-a", "agency-b"], attendanceEnabled: true },
  { id: "disabled", agencyIds: ["agency-a"], attendanceEnabled: false },
  { id: "legacy", name: "Legada", technicianId: "agency-a", attendanceEnabled: true },
  { id: "unassigned", agencyIds: [], technicianId: "agency-a", attendanceEnabled: true },
];
const plain = (value) => JSON.parse(JSON.stringify(value));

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

function agencySetup(overrides = {}, names = []) {
  return setup(["getTeamAnalysisAgency", "getTeamAnalysisStores", "getDashboardStores", "hasStoreAgencyAccess", ...names], {
    currentProfile: { id: "admin", role: "admin", sessionToken: "session-a" },
    activeTechnicianContext: null, technicians: agencies,
    analysisAgencyId: "", mobileAgencySelectionId: "", stores: agencyStores,
    isStoreModuleEnabled: (store, module) => module === "attendances" && store.attendanceEnabled,
    ...overrides,
  });
}

function teamModule() {
  const hooks = {};
  const window = { __testHooks: hooks };
  const marker = "  window.TeamAnalysisModule = { mount, destroy };";
  vm.runInNewContext(teamSource.replace(marker, `window.__testHooks.stateFor = (root) => states.get(root);\n${marker}`), {
    window, document: { querySelector() { return null; } },
  });
  const listeners = {};
  const root = {
    innerHTML: "", hidden: false, isConnected: true,
    classList: { add() {}, remove() {} },
    setAttribute() {}, removeAttribute() {}, querySelector() { return null; },
    addEventListener(name, handler) { listeners[name] = handler; },
    removeEventListener(name, handler) { if (listeners[name] === handler) delete listeners[name]; },
    replaceChildren() { this.innerHTML = ""; },
  };
  return { window, hooks, root };
}

function emptyTeamPayload(scope) {
  return { stores: scope, professionals: [], metrics: { total: 0, purchases: 0, revenue: 0, service_value: 0 } };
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

test("visão geral recebe somente lojas da agência selecionada com Atendimentos e é destruída ao sair", () => {
  const calls = [];
  const root = {};
  const rpc = () => {};
  const context = agencySetup({
    analysisAgencyId: "agency-a",
    teamAnalyticsPanel: root,
    authenticatedRpc: rpc, showAppNotification() {},
    window: { TeamAnalysisModule: { mount: (args) => calls.push(args), destroy: (element) => calls.push(element) } },
  }, ["renderTeamAnalysis"]);
  context.renderTeamAnalysis(true);
  assert.equal(root.hidden, false);
  const mounted = calls.find((call) => call?.stores);
  assert.deepEqual(Array.from(mounted.stores, (store) => store.id), ["a", "shared", "legacy"]);
  assert.equal(mounted.agencyId, "agency-a");
  assert.equal(mounted.agencyName, "Agência Aurora");
  assert.equal(mounted.rpc, rpc);
  assert.notEqual(mounted.profile, context.currentProfile, "o módulo recebe uma cópia da sessão");
  context.renderTeamAnalysis(false);
  assert.equal(root.hidden, true);
  assert.equal(calls.at(-1), root);
});

test("admin sem agência válida recebe seleção explícita sem montar ou consultar um resumo global", () => {
  for (const selection of ["", "all", "agency-removed"]) {
    let mounts = 0;
    let destroys = 0;
    let rpcCalls = 0;
    const root = { innerHTML: "dados anteriores" };
    const context = agencySetup({
      analysisAgencyId: selection, mobileAgencySelectionId: selection,
      teamAnalyticsPanel: root,
      authenticatedRpc() { rpcCalls += 1; }, showAppNotification() {},
      window: { TeamAnalysisModule: {
        mount() { mounts += 1; },
        destroy() { destroys += 1; root.innerHTML = ""; },
      } },
    }, ["renderTeamAnalysis"]);
    assert.equal(context.getTeamAnalysisAgency(), null, selection);
    assert.deepEqual(Array.from(context.getTeamAnalysisStores(null)), [], selection);
    context.renderTeamAnalysis(true);
    assert.equal(root.hidden, false, selection);
    assert.equal(mounts, 0, selection);
    assert.equal(rpcCalls, 0, selection);
    assert.ok(destroys > 0, selection);
    assert.match(root.innerHTML, /agência/i, selection);
    assert.doesNotMatch(root.innerHTML, /dados anteriores/, selection);
  }
});

test("admin adota uma agência mobile válida e a seleção explícita tem prioridade", () => {
  const context = agencySetup({ mobileAgencySelectionId: "agency-b" });
  assert.deepEqual(plain(context.getTeamAnalysisAgency()), { id: "agency-b", name: "jardim" });
  assert.deepEqual(Array.from(context.getTeamAnalysisStores(context.getTeamAnalysisAgency()), (store) => store.id), ["b", "shared"]);
  context.analysisAgencyId = "agency-a";
  assert.deepEqual(plain(context.getTeamAnalysisAgency()), { id: "agency-a", name: "Agência Aurora" });
  context.mobileAgencySelectionId = "all";
  assert.equal(context.getTeamAnalysisAgency().id, "agency-a");
  context.analysisAgencyId = "agency-removed";
  context.mobileAgencySelectionId = "agency-b";
  assert.equal(context.getTeamAnalysisAgency(), null, "seleção explícita inválida não usa uma agência anterior como fallback");
});

test("conta de agência e contexto administrativo fixo ignoram seletores de outras agências", () => {
  const technician = agencySetup({
    currentProfile: { id: "agency-a", role: "technician", fullName: "Conta Aurora", username: "aurora" },
    analysisAgencyId: "agency-b", mobileAgencySelectionId: "agency-b",
  });
  assert.deepEqual(plain(technician.getTeamAnalysisAgency()), { id: "agency-a", name: "Conta Aurora" });
  assert.deepEqual(Array.from(technician.getTeamAnalysisStores(technician.getTeamAnalysisAgency()), (store) => store.id), ["a", "shared", "legacy"]);
  const fixed = agencySetup({
    activeTechnicianContext: { id: "agency-b", fullName: "Contexto Jardim", username: "jardim" },
    analysisAgencyId: "agency-a", mobileAgencySelectionId: "agency-a",
  });
  assert.deepEqual(plain(fixed.getTeamAnalysisAgency()), { id: "agency-b", name: "Contexto Jardim" });
  assert.deepEqual(Array.from(fixed.getTeamAnalysisStores(fixed.getTeamAnalysisAgency()), (store) => store.id), ["b", "shared"]);
  const client = agencySetup({ currentProfile: { id: "client", role: "store", storeId: "a" }, analysisAgencyId: "agency-a" });
  assert.equal(client.getTeamAnalysisAgency(), null);
});

test("trocar agência remonta mesmo com as mesmas lojas e a resposta anterior não substitui a atual", async () => {
  const { window, hooks, root } = teamModule();
  const pending = [];
  const sharedStores = [agencyStores.find((store) => store.id === "shared")];
  const context = agencySetup({
    stores: sharedStores, analysisAgencyId: "agency-a", teamAnalyticsPanel: root, window,
    authenticatedRpc: (_name, args) => new Promise((resolve) => pending.push({ args, resolve })),
    showAppNotification() {},
  }, ["renderTeamAnalysis"]);
  context.renderTeamAnalysis(true);
  const firstState = hooks.stateFor(root);
  const first = firstState.promise;
  context.analysisAgencyId = "agency-b";
  context.renderTeamAnalysis(true);
  const secondState = hooks.stateFor(root);
  assert.notEqual(secondState, firstState, "a identidade da agência faz parte do ciclo de montagem");
  assert.equal(pending.length, 2);
  assert.deepEqual(Array.from(pending[1].args.p_store_ids), ["shared"]);
  pending[1].resolve(emptyTeamPayload(sharedStores));
  assert.equal((await secondState.promise).status, "ready");
  const currentHTML = root.innerHTML;
  pending[0].resolve(emptyTeamPayload(sharedStores));
  assert.equal((await first).status, "superseded");
  assert.equal(root.innerHTML, currentHTML);
  assert.equal(hooks.stateFor(root), secondState);
});

test("retirar a seleção da agência invalida a requisição e mantém o convite de seleção", async () => {
  const { window, hooks, root } = teamModule();
  let finish;
  const scope = [agencyStores[0]];
  const context = agencySetup({
    stores: scope, analysisAgencyId: "agency-a", teamAnalyticsPanel: root, window,
    authenticatedRpc: () => new Promise((resolve) => { finish = resolve; }), showAppNotification() {},
  }, ["renderTeamAnalysis"]);
  context.renderTeamAnalysis(true);
  const request = hooks.stateFor(root).promise;
  context.analysisAgencyId = "";
  context.renderTeamAnalysis(true);
  assert.equal(hooks.stateFor(root), undefined);
  const placeholder = root.innerHTML;
  assert.match(placeholder, /agência/i);
  finish(emptyTeamPayload(scope));
  assert.equal((await request).status, "superseded");
  assert.equal(root.innerHTML, placeholder);
});

test("seletor de agência sincroniza a carteira e remove a análise antiga antes de renderizar", () => {
  const events = [];
  const root = { innerHTML: "dados da agência anterior" };
  const context = agencySetup({
    analysisAgencyId: "agency-a", mobileAgencySelectionId: "agency-a", teamAnalyticsPanel: root,
    isManagedClientWorkspace: () => false,
    window: { TeamAnalysisModule: { destroy(element) {
      assert.equal(element, root);
      events.push("destroy");
      root.innerHTML = "";
    } } },
    renderAll() {
      assert.equal(root.innerHTML, "", "nenhum resultado da agência anterior persiste durante a renderização");
      events.push("render");
    },
  }, ["setTeamAnalysisAgency"]);
  context.setTeamAnalysisAgency("agency-b");
  assert.equal(context.analysisAgencyId, "agency-b");
  assert.equal(context.mobileAgencySelectionId, "agency-b");
  assert.deepEqual(events, ["destroy", "render"]);
  context.setTeamAnalysisAgency("agency-b");
  assert.equal(events.length, 2, "seleção repetida preserva a análise existente");
  context.setTeamAnalysisAgency("agency-removed");
  assert.equal(context.analysisAgencyId, "");
  assert.equal(context.mobileAgencySelectionId, "");
  assert.deepEqual(events, ["destroy", "render", "destroy", "render"]);
});

test("seletor não altera a agência fixa nem o contexto de um cliente", () => {
  const cases = [
    { currentProfile: { id: "agency-a", role: "technician" } },
    { activeTechnicianContext: { id: "agency-a" } },
    { currentProfile: { id: "client", role: "store", storeId: "a" } },
    { isManagedClientWorkspace: () => true },
  ];
  for (const restrictions of cases) {
    let changes = 0;
    const context = agencySetup({
      analysisAgencyId: "agency-a", mobileAgencySelectionId: "agency-a",
      teamAnalyticsPanel: {}, isManagedClientWorkspace: () => false,
      window: { TeamAnalysisModule: { destroy() { changes += 1; } } },
      renderAll() { changes += 1; },
      ...restrictions,
    }, ["setTeamAnalysisAgency"]);
    context.setTeamAnalysisAgency("agency-b");
    assert.equal(context.analysisAgencyId, "agency-a");
    assert.equal(context.mobileAgencySelectionId, "agency-a");
    assert.equal(changes, 0);
  }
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
