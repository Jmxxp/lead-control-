"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/app.js"), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `função ${name} deve existir`);
  const remaining = source.slice(start);
  const next = remaining.slice(1).search(/^(?:async )?function \w+\(/m);
  return next < 0 ? remaining : remaining.slice(0, next + 1);
}
function harness(names, dependencies) {
  const context = { ...dependencies };
  vm.createContext(context);
  vm.runInContext(names.map(functionSource).join("\n"), context);
  return context;
}
function workspaceHarness(overrides = {}) {
  const calls = [];
  const store = { id: "client", name: "Ótica", username: "otica", agencyIds: ["agency"], leadEnabled: true, prospectionEnabled: true, attendanceEnabled: true };
  const context = harness(["isManagedClientWorkspace", "isStoreModuleEnabled", "setClientWorkspaceTab", "clientWorkspaceManagementMarkup", "hasStoreAgencyAccess"], {
    currentProfile: { role: "admin", id: "admin" },
    activeStoreContext: store,
    activeTechnicianContext: null,
    clientWorkspaceTab: "operation",
    clientWorkspaceLastOperationModule: "prospections",
    clientWorkspaceProspectionOperation: true,
    clientWorkspaceTabChanging: false,
    activeSystemModule: "prospections",
    companyWorkspaceSection: "clients",
    selectedAnalyticsStoreId: "",
    unifiedAnalysisModule: "leads",
    clientWorkspaceButtons: [{}, {}, {}],
    mobileAgencySelectionId: "agency",
    window: {
      ProspectionsModule: { requestDeactivate: async () => true, activate: () => calls.push("activate"), deactivate: () => calls.push("deactivate") },
      AttendancesModule: { resumeVisibleUpdates: async () => calls.push("resume-visible"), activate: () => calls.push("activate"), deactivate: () => calls.push("deactivate") },
    },
    document: { body: { classList: { contains: (name) => name === "is-prospections-operation" } } },
    clearAnalyticsFilters: () => calls.push("clear-filters"),
    syncAiChatStoreScope: (id) => calls.push(["scope", id]),
    destroyEmbeddedAnalyses: () => calls.push("destroy-analysis"),
    closeAiChat() {},
    renderAll: () => calls.push("render"),
    renderClientWorkspaceContext: () => calls.push("context"),
    canUseSystemModule: (module) => store[`${module === "leads" ? "lead" : module === "prospections" ? "prospection" : "attendance"}Enabled`],
    resolveAvailableSystemModule: () => "leads",
    setSystemModule: async (module) => { calls.push(["module", module]); context.activeSystemModule = module; },
    canManageStoreAccount: () => true,
    escapeHtml: (value) => String(value),
    ...overrides,
  });
  return { context, calls, store };
}

test("abas suspendem a operação sem desativar ou recriar os módulos e a análise fica fixa no cliente", async () => {
  const { context, calls } = workspaceHarness();
  await context.setClientWorkspaceTab("analysis");
  assert.equal(context.clientWorkspaceTab, "analysis");
  assert.equal(context.activeSystemModule, "prospections");
  assert.equal(context.selectedAnalyticsStoreId, "client");
  assert.equal(context.companyWorkspaceSection, "analytics");
  assert.equal(context.unifiedAnalysisModule, "prospections");
  await context.setClientWorkspaceTab("management");
  assert.equal(context.companyWorkspaceSection, "clients");
  assert.ok(calls.includes("destroy-analysis"));
  await context.setClientWorkspaceTab("operation");
  assert.equal(context.clientWorkspaceTab, "operation");
  assert.equal(calls.some((call) => call === "activate" || call === "deactivate"), false);
  assert.equal(context.mobileAgencySelectionId, "agency");
});

test("cancelar a saída de uma configuração de Prospecções mantém a operação selecionada", async () => {
  const { context, calls } = workspaceHarness({ window: { ProspectionsModule: { requestDeactivate: async () => false } } });
  await context.setClientWorkspaceTab("management");
  assert.equal(context.clientWorkspaceTab, "operation");
  assert.equal(context.companyWorkspaceSection, "clients");
  assert.equal(context.clientWorkspaceTabChanging, false);
  assert.equal(calls.includes("render"), false);
});

test("retomar Atendimentos drena as atualizações visíveis sem nova ativação", async () => {
  const { context, calls } = workspaceHarness({ activeSystemModule: "attendances" });
  await context.setClientWorkspaceTab("analysis");
  assert.equal(context.unifiedAnalysisModule, "attendances");
  await context.setClientWorkspaceTab("operation");
  assert.equal(calls.filter((call) => call === "resume-visible").length, 1);
  assert.equal(calls.some((call) => call === "activate" || call === "deactivate"), false);
});

test("cliente sem módulos pode ser gerenciado sem ativar um recurso bloqueado", async () => {
  const { context, calls } = workspaceHarness({ activeSystemModule: "none" });
  context.activeStoreContext.leadEnabled = false;
  context.activeStoreContext.prospectionEnabled = false;
  context.activeStoreContext.attendanceEnabled = false;
  await context.setClientWorkspaceTab("management");
  await context.setClientWorkspaceTab("analysis");
  await context.setClientWorkspaceTab("operation");
  assert.equal(context.activeSystemModule, "none");
  assert.equal(calls.some((call) => Array.isArray(call) && call[0] === "module"), false);
});

test("revogação de acesso durante a suspensão escolhe um módulo permitido ao retornar", async () => {
  const { context, calls } = workspaceHarness({ activeSystemModule: "attendances" });
  await context.setClientWorkspaceTab("management");
  context.activeStoreContext.attendanceEnabled = false;
  await context.setClientWorkspaceTab("operation");
  assert.equal(context.activeSystemModule, "leads");
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === "module" && call[1] === "leads"));
  assert.equal(calls.includes("resume-visible"), false);
});

test("gestão usa as ações reais existentes e mantém as permissões de agência e Admin", () => {
  const { context, store } = workspaceHarness();
  const admin = context.clientWorkspaceManagementMarkup(store);
  assert.match(admin, /data-account-edit="store" data-account-id="client"/);
  assert.match(admin, /data-store-access="client"/);
  assert.match(admin, /data-store-export="client"/);
  assert.match(admin, /data-account-delete="store"/);
  assert.doesNotMatch(admin, /data-account-deactivate/);
  context.currentProfile = { role: "technician", id: "agency" };
  const agency = context.clientWorkspaceManagementMarkup(store);
  assert.match(agency, /data-account-deactivate="store"/);
  assert.match(agency, /data-account-edit="store"/);
  assert.doesNotMatch(agency, /data-store-access|data-account-delete/);
});

function mutationHarness(overrides = {}) {
  const calls = [];
  const context = harness(["deleteManagedAccount", "confirmDeactivateStoreAccess", "hasStoreAgencyAccess"], {
    currentProfile: { role: "admin", id: "admin" },
    activeTechnicianContext: null,
    activeStoreContext: { id: "client" },
    activeSystemModule: "leads",
    stores: [{ id: "client", name: "Cliente", agencyIds: ["agency"] }],
    authenticatedRpc: async (name, args) => calls.push([name, plain(args)]),
    refreshRemoteState: async () => { calls.push("refresh"); context.stores = []; },
    returnToAdmin: async (args) => { calls.push(["return", plain(args)]); context.activeStoreContext = null; },
    renderAll: () => calls.push("render"),
    showAppNotification: (...args) => calls.push(["notification", ...args]),
    readableError: (error) => error.message,
    openConfirmModal: (options) => { context.confirmation = options; },
    ...overrides,
  });
  return { context, calls };
}

test("excluir o cliente aberto limpa o contexto após o sucesso da RPC", async () => {
  const { context, calls } = mutationHarness();
  await context.deleteManagedAccount("store", "client");
  assert.deepEqual(calls.slice(0, 3), [["lc_delete_store_permanently", { p_store_id: "client" }], "refresh", ["return", { force: true }]]);
  assert.equal(context.activeStoreContext, null);
});

test("desativar o cliente aberto exige a confirmação existente e retorna à carteira", async () => {
  const { context, calls } = mutationHarness({ currentProfile: { role: "technician", id: "agency" } });
  context.confirmDeactivateStoreAccess("client");
  assert.equal(calls.length, 0);
  assert.equal(context.confirmation.confirmText, "Desativar");
  await context.confirmation.action();
  assert.deepEqual(calls.slice(0, 3), [["lc_deactivate_store_access", { p_store_id: "client" }], "refresh", ["return", { force: true }]]);
  assert.equal(context.activeStoreContext, null);
});

test("análise descartada antes do microtask não monta consultas nem assinaturas ocultas", async () => {
  const queue = [];
  const calls = [];
  const root = { dataset: {}, innerHTML: "" };
  const context = harness(["scheduleEmbeddedAnalysis"], {
    companyWorkspaceSection: "analytics", selectedAnalyticsStoreId: "client", unifiedAnalysisModule: "attendances",
    currentProfile: { role: "admin" }, activeTechnicianContext: null,
    window: { AttendancesModule: { renderEmbeddedAnalysis: async () => calls.push("mount") } },
    queueMicrotask: (callback) => queue.push(callback), escapeHtml: String,
    getDashboardStores: () => [], authenticatedRpc() {}, attendanceRealtime: {}, showAppNotification() {},
  });
  context.scheduleEmbeddedAnalysis("attendances", root, { id: "client", name: "Cliente" });
  context.companyWorkspaceSection = "clients";
  delete root.dataset.analysisGeneration;
  await queue[0]();
  assert.equal(calls.length, 0);
});
