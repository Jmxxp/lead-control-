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

function harness(names, dependencies = {}) {
  const context = { ...dependencies };
  vm.createContext(context);
  vm.runInContext(names.map(functionSource).join("\n"), context);
  return context;
}

function walletHarness(overrides = {}) {
  const calls = [];
  const context = harness([
    "hasStoreAgencyAccess", "getDashboardStores", "isMobileManagementViewport", "mobileAgencyWalletStores",
    "selectMobileAgency", "returnToMobileAgencies", "isManagedClientWorkspace", "getAnalysisContextStores",
  ], {
    window: { matchMedia: () => ({ matches: true }) },
    currentProfile: { role: "admin", id: "admin" },
    activeTechnicianContext: null,
    activeStoreContext: null,
    mobileAgencySelectionId: "",
    companyWorkspaceSection: "analytics",
    selectedAnalyticsStoreId: "store-b",
    technicians: [{ id: "agency-a" }, { id: "agency-b" }],
    stores: [
      { id: "store-a", agencyIds: ["agency-a"] },
      { id: "store-b", agencyIds: ["agency-b"] },
      { id: "shared", agencyIds: ["agency-a", "agency-b"] },
      { id: "unassigned", agencyIds: [] },
    ],
    clientWalletSearch: { value: "busca antiga" },
    clientAccessFilter: { value: "none" },
    clientAgencyFilter: { value: "agency-b" },
    analyticsClientSearch: { value: "cliente antigo" },
    syncAiChatStoreScope: (value) => calls.push(["scope", value]),
    renderAll: () => calls.push(["render"]),
    mobileAgencyBack: { focus: () => calls.push(["focus", "back"]) },
    agencyWalletSearch: { focus: () => calls.push(["focus", "search"]) },
    clientManagementArea: { scrollIntoView() {} },
    ...overrides,
  });
  return { context, calls };
}

test("selecionar agência no celular mostra somente os próprios clientes e os compartilhados", () => {
  const { context } = walletHarness();
  context.selectMobileAgency("agency-a");
  assert.equal(context.mobileAgencySelectionId, "agency-a");
  assert.deepEqual(plain(context.mobileAgencyWalletStores(context.getDashboardStores())).map((s) => s.id), ["store-a", "shared"]);
  assert.equal(context.companyWorkspaceSection, "clients");
  assert.equal(context.selectedAnalyticsStoreId, "");
  assert.equal(context.clientWalletSearch.value, "");
  assert.equal(context.analyticsClientSearch.value, "");
  assert.equal(context.clientAccessFilter.value, "all");
  assert.equal(context.clientAgencyFilter.value, "all");
  assert.equal(context.getDashboardStores().length, 4, "o recorte visual não muda a autorização nem a carteira usada pelos backups");
});

test("trocar agência limpa o recorte anterior; toda carteira inclui clientes sem agência", () => {
  const { context, calls } = walletHarness();
  context.selectMobileAgency("agency-a");
  context.returnToMobileAgencies();
  assert.equal(context.mobileAgencySelectionId, "");
  assert.ok(calls.some((call) => call[0] === "focus" && call[1] === "search"));
  context.selectMobileAgency("agency-b");
  assert.deepEqual(plain(context.mobileAgencyWalletStores(context.getDashboardStores())).map((s) => s.id), ["store-b", "shared"]);
  context.selectMobileAgency("all");
  assert.equal(context.mobileAgencyWalletStores(context.getDashboardStores()).length, 4);
});

test("seleção mobile não altera desktop, conta de agência nem contextos já autorizados", () => {
  for (const overrides of [
    { window: { matchMedia: () => ({ matches: false }) } },
    { currentProfile: { role: "technician", id: "agency-b" } },
    { activeTechnicianContext: { id: "agency-b" } },
  ]) {
    const { context, calls } = walletHarness(overrides);
    context.selectMobileAgency("agency-a");
    assert.equal(context.mobileAgencySelectionId, "");
    assert.equal(calls.length, 0);
    context.mobileAgencySelectionId = "agency-a";
    const authorized = context.getDashboardStores();
    assert.deepEqual(plain(context.mobileAgencyWalletStores(authorized)), plain(authorized));
  }
  const { context, calls } = walletHarness();
  context.selectMobileAgency("removed-agency");
  assert.equal(calls.length, 0);
});

function cardHarness(overrides = {}) {
  const { context, calls } = walletHarness(overrides);
  Object.assign(context, {
    escapeHtml: (value) => String(value),
    normalizeSearchText: (value) => String(value).toLowerCase(),
    renderProfileAvatar: () => "",
    canManageStoreAccount: () => true,
    storeListPanel: { hidden: false },
    storeList: { innerHTML: "" },
    technicianListPanel: { hidden: false },
    technicianList: { innerHTML: "" },
    clientWalletSearch: { value: "" },
    clientAgencyFilter: { value: "all" },
    clientAccessFilter: { value: "all" },
    agencyWalletSearch: { value: "" },
    agencyWalletFilter: { value: "all" },
    clearClientWalletSearch: {},
    clearAgencyWalletSearch: {},
    storeEmptyState: {},
    storeEmptyTitle: {},
    storeEmptyText: {},
    technicianEmptyState: { querySelector: () => ({ textContent: "" }) },
    getCapacityPercent: () => 50,
    sortClientWalletStores: (rows) => rows,
    getClientWalletOrderAgencyId: () => null,
    renderClientOrderControl() {},
  });
  context.stores = context.stores.map((store) => ({
    name: store.id, username: store.id, agencyNames: [], leadEnabled: true,
    prospectionEnabled: true, attendanceEnabled: true, leadsCount: 1, salesCount: 1,
    ...store,
  }));
  context.technicians = context.technicians.map((agency) => ({
    username: agency.id, fullName: agency.id, storeCount: 1, storeLimit: 5,
    prospectionStoreCount: 1, prospectionStoreLimit: 5,
    ...agency,
  }));
  vm.runInContext(["renderManagementCardTools", "renderStoreList", "renderTechnicianList", "analyzeStore"].map(functionSource).join("\n"), context);
  return { context, calls };
}

test("cada cliente no celular é uma única linha clicável sem botões de gestão expostos", () => {
  const { context } = cardHarness();
  context.renderStoreList();
  const html = context.storeList.innerHTML;
  assert.equal((html.match(/<button class="mobile-client-row"/g) || []).length, 4);
  assert.equal((html.match(/data-store-login="store-a"/g) || []).length, 1);
  assert.match(html, /aria-label="Entrar em store-a"/);
  assert.doesNotMatch(html, /data-store-analyze|data-store-export|data-store-access|data-account-edit|data-account-delete|management-stats|feature-plan-badge/);
});

test("gestão mantém ações abertas no desktop e as permissões da conta de agência", () => {
  const desktop = cardHarness({ window: { matchMedia: () => ({ matches: false }) } }).context;
  desktop.renderStoreList();
  assert.equal((desktop.storeList.innerHTML.match(/<details class="management-card-tools" open>/g) || []).length, 4);
  const agency = cardHarness({ currentProfile: { role: "technician", id: "agency-b" }, window: { matchMedia: () => ({ matches: false }) } }).context;
  agency.renderStoreList();
  assert.match(agency.storeList.innerHTML, /data-account-deactivate/);
  assert.doesNotMatch(agency.storeList.innerHTML, /data-account-delete|data-store-access/);
});

test("agência tem Ver clientes e fallback Acessar sem misturar as ações secundárias", () => {
  const { context } = cardHarness();
  context.renderTechnicianList();
  const html = context.technicianList.innerHTML;
  const primary = html.replace(/<details class="management-card-tools"[\s\S]*?<\/details>/g, "");
  assert.match(primary, /data-mobile-agency-select="agency-a"/);
  assert.match(primary, /data-technician-login="agency-a"/);
  assert.doesNotMatch(primary, /data-account-edit|data-account-delete/);
  assert.match(html, /Gerenciar agência/);
  assert.equal((html.match(/data-account-edit="technician"/g) || []).length, 2);
});

test("uma chamada de análise fora da agência escolhida não muda o cliente selecionado", async () => {
  const { context, calls } = cardHarness();
  context.mobileAgencySelectionId = "agency-a";
  context.selectedAnalyticsStoreId = "store-a";
  await context.analyzeStore("store-b");
  assert.equal(context.selectedAnalyticsStoreId, "store-a");
  assert.equal(calls.length, 0);
});

test("cliente aberto no desktop continua fixo na análise ao reduzir a tela, sem perder a agência da carteira", () => {
  let mobile = false;
  const { context } = walletHarness({ window: { matchMedia: () => ({ matches: mobile }) } });
  context.mobileAgencySelectionId = "agency-a";
  context.activeStoreContext = context.stores.find((store) => store.id === "store-b");
  assert.deepEqual(Array.from(context.getAnalysisContextStores(), (store) => store.id), ["store-b"]);
  mobile = true;
  assert.deepEqual(Array.from(context.getAnalysisContextStores(), (store) => store.id), ["store-b"]);
  context.activeStoreContext = null;
  assert.deepEqual(Array.from(context.getAnalysisContextStores(), (store) => store.id), ["store-a", "shared"]);
  assert.equal(context.mobileAgencySelectionId, "agency-a");
});

function analyticsHarness() {
  const filters = Object.fromEntries([
    "analyticsChannelFilter", "analyticsCampaignFilter", "analyticsConclusionFilter", "analyticsLifecycleFilter",
    "analyticsQualifiedFilter", "analyticsVisitedFilter", "analyticsScheduledFilter", "analyticsBoughtFilter", "analyticsOwnerFilter",
    "analyticsSingleDate", "analyticsStartDate", "analyticsEndDate",
  ].map((id) => [id, { value: "" }]));
  const custom = { value: "" };
  const rows = [
    { id: "first", storeId: "selected", contactDate: "2026-12-01", channel: "Instagram", bought: "Sim", customValues: { origin: "Site" } },
    { id: "last", storeId: "selected", contactDate: "2026-12-08", channel: "Instagram", bought: "Sim", customValues: { origin: "Site" } },
    { id: "other-channel", storeId: "selected", contactDate: "2026-12-04", channel: "WhatsApp", bought: "Sim", customValues: { origin: "Site" } },
    { id: "later", storeId: "selected", contactDate: "2026-12-09", channel: "Instagram", bought: "Sim", customValues: { origin: "Site" } },
    { id: "other-store", storeId: "other", contactDate: "2026-12-04", channel: "Instagram", bought: "Sim", customValues: { origin: "Site" } },
  ];
  const context = harness([
    "analyticsFilterSnapshot", "getAnalyticsBaseLeads", "getAnalyticsLeads", "clearAnalyticsFilters", "getLeadDateValue", "setAnalyticsQuickRange",
    "analyticsOwnerNames", "analyticsOwnerFilterValue", "selectAnalyticsOwner", "renderAnalyticsOwnerScope", "handleAnalyticsClick", "exportLeadsToExcel",
  ], {
    ...filters,
    selectedAnalyticsStoreId: "selected",
    $: (selector) => {
      assert.equal(selector, "[data-analytics-date-mode].is-active", "o modo de data deve ter seletor próprio, sem depender de outro controle segmentado");
      return { dataset: { analyticsDateMode: "range" } };
    },
    analyticsCustomFilters: { querySelectorAll: () => [custom] },
    getCustomFilterValues: () => custom.value ? [{ categoryId: "origin", value: custom.value }] : [],
    getSelectedOptionText: (control) => control.value,
    getDashboardLeads: () => rows,
    getDashboardStores: () => [{ id: "selected", name: "Loja selecionada" }],
    currentProfile: { role: "admin" },
    analyticsOwnerScope: { hidden: true },
    analyticsOwnerSelection: { textContent: "" },
    analyticsOwnerOptions: { innerHTML: "", querySelectorAll: () => [] },
    escapeHtml: (value) => String(value),
    getLeadSortDate: (lead) => lead.contactDate,
    slugifyFileName: (value) => value,
    showAppNotification() {},
    downloadLeadsWorkbook: (values) => { context.exported = values; },
    inferLeadLifecycleStatus: () => "new",
    renderAdminAnalytics() {},
    toLocalDateInput: (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
  });
  return { context, custom, rows };
}

test("análise aplica período inclusivo e parâmetros sem misturar clientes", () => {
  const { context, custom } = analyticsHarness();
  context.analyticsChannelFilter.value = "Instagram";
  context.analyticsBoughtFilter.value = "Sim";
  context.analyticsStartDate.value = "2026-12-01";
  context.analyticsEndDate.value = "2026-12-08";
  custom.value = "Site";
  assert.deepEqual(Array.from(context.getAnalyticsLeads(), (row) => row.id), ["first", "last"]);
  assert.deepEqual(plain(context.analyticsFilterSnapshot()), {
    count: 4,
    summary: "01/12/2026 – 08/12/2026 · Instagram · Sim · +1 filtro",
  });
  context.clearAnalyticsFilters();
  assert.equal(context.getAnalyticsLeads().length, 4);
  assert.deepEqual(plain(context.analyticsFilterSnapshot()), { count: 0, summary: "Todo o período" });
});

test("atalhos Mês e Ano usam os períodos correntes do calendário", () => {
  const { context } = analyticsHarness();
  const now = new Date();
  context.setAnalyticsQuickRange("month");
  assert.equal(context.analyticsStartDate.value, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`);
  context.setAnalyticsQuickRange("year");
  assert.equal(context.analyticsStartDate.value, `${now.getFullYear()}-01-01`);
});

test("clicar no responsável filtra métricas, gráficos e exportação mantendo período e parâmetros", () => {
  const { context, rows } = analyticsHarness();
  rows[0].ownerName = " Ana ";
  rows[1].ownerName = "Bruno";
  rows[2].ownerName = "Ana";
  rows[3].ownerName = "Ana";
  rows[4].ownerName = "Responsável de outro cliente";
  context.analyticsChannelFilter.value = "Instagram";
  context.analyticsStartDate.value = "2026-12-01";
  context.analyticsEndDate.value = "2026-12-08";
  context.renderAdminAnalytics = () => {
    context.visibleRows = context.getAnalyticsLeads();
    context.renderAnalyticsOwnerScope();
  };
  context.handleAnalyticsClick({ target: { closest: (selector) => selector === "[data-analytics-owner]"
    ? { dataset: { analyticsOwner: "name:Ana" } }
    : null } });
  assert.equal(context.analyticsOwnerFilter.value, "name:Ana");
  assert.deepEqual(Array.from(context.visibleRows, (row) => row.id), ["first"]);
  assert.deepEqual(Array.from(context.getAnalyticsBaseLeads(), (row) => row.id), ["first", "later"], "a fonte dos gráficos também respeita o responsável");
  assert.deepEqual(Array.from(context.getAnalyticsLeads({ ignoreOwner: true }), (row) => row.id), ["first", "last"], "as alternativas de responsável mantêm o mesmo período e canal");
  assert.deepEqual(Array.from(context.analyticsOwnerNames()), ["Ana", "Bruno"]);
  assert.equal(context.analyticsChannelFilter.value, "Instagram");
  assert.equal(context.analyticsStartDate.value, "2026-12-01");
  assert.equal(context.analyticsEndDate.value, "2026-12-08");
  assert.match(context.analyticsOwnerOptions.innerHTML, /data-analytics-owner="name:Ana" aria-pressed="true"/);
  context.exportLeadsToExcel();
  assert.deepEqual(Array.from(context.exported, (row) => row.id), ["first"]);
  context.selectAnalyticsOwner("");
  assert.deepEqual(Array.from(context.visibleRows, (row) => row.id), ["first", "last"]);
});

test("sem responsável não recebe nomes inventados e cliente sem atribuições não exibe a faixa", () => {
  const { context, rows } = analyticsHarness();
  context.renderAnalyticsOwnerScope();
  assert.equal(context.analyticsOwnerScope.hidden, true);
  assert.equal(context.analyticsOwnerOptions.innerHTML, "");
  rows[0].ownerName = "Ana";
  context.analyticsStartDate.value = "2026-12-01";
  context.analyticsEndDate.value = "2026-12-08";
  context.analyticsOwnerFilter.value = "unassigned";
  context.renderAnalyticsOwnerScope();
  assert.equal(context.analyticsOwnerScope.hidden, false);
  assert.deepEqual(Array.from(context.getAnalyticsLeads(), (row) => row.id), ["last", "other-channel"]);
  const before = context.analyticsOwnerFilter.value;
  context.selectAnalyticsOwner("name:Não cadastrado");
  assert.equal(context.analyticsOwnerFilter.value, before);
  context.clearAnalyticsFilters();
  assert.equal(context.analyticsOwnerFilter.value, "");
});

test("exportação conserva o mesmo botão e retorna à barra ao voltar para desktop", () => {
  const calls = [];
  let mobile = true;
  const exportButton = {};
  const context = harness(["isMobileManagementViewport", "syncMobileManagementLayout"], {
    window: { matchMedia: () => ({ matches: mobile }) },
    analyticsFilterDisclosure: { open: true },
    exportLeadsButton: exportButton,
    analyticsExportFooter: { appendChild: (button) => calls.push(["footer", button]) },
    analyticsActions: { prepend: (button) => calls.push(["toolbar", button]) },
  });
  context.syncMobileManagementLayout();
  assert.equal(context.analyticsFilterDisclosure.open, false);
  mobile = false;
  context.syncMobileManagementLayout();
  assert.equal(context.analyticsFilterDisclosure.open, true);
  assert.deepEqual(calls, [["footer", exportButton], ["toolbar", exportButton]]);
});
