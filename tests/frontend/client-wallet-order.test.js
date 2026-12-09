"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/app.js"), "utf8");
const AGENCY_A = "00000000-0000-4000-8000-000000000001";
const AGENCY_B = "00000000-0000-4000-8000-000000000002";
const STORE_A = "00000000-0000-4000-8000-000000000011";
const STORE_B = "00000000-0000-4000-8000-000000000012";
const STORE_C = "00000000-0000-4000-8000-000000000013";
const plain = (value) => JSON.parse(JSON.stringify(value));

function functionSource(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `função ${name} deve existir`);
  const remaining = source.slice(start);
  const next = remaining.slice(1).search(/^(?:async )?function \w+\(/m);
  return next < 0 ? remaining : remaining.slice(0, next + 1);
}

function harness(names, overrides = {}) {
  const context = {
    currentProfile: { id: "admin", role: "admin", sessionToken: "session-a" },
    activeTechnicianContext: null,
    activeStoreContext: null,
    mobileAgencySelectionId: "",
    clientAgencyFilter: { value: "all" },
    technicians: [{ id: AGENCY_A, fullName: "Prime" }, { id: AGENCY_B, fullName: "Outra" }],
    clientWalletOrders: new Map(),
    isMobileManagementViewport: () => true,
    ...overrides,
  };
  vm.createContext(context);
  vm.runInContext(names.map(functionSource).join("\n"), context);
  return context;
}

const helperNames = ["clientWalletOrderScopeKey", "normalizeClientWalletOrder", "applyClientWalletOrders", "sortClientWalletStores", "getClientWalletOrderAgencyId"];

test("ordenação usa IDs, mantém novos clientes no final e não altera os registros recebidos", () => {
  const context = harness(helperNames);
  context.applyClientWalletOrders([{ agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A, "deleted-store"], revision: 3 }]);
  const rows = Object.freeze([
    Object.freeze({ id: STORE_C, name: "Novo cliente" }),
    Object.freeze({ id: STORE_A, name: "Nome igual" }),
    Object.freeze({ id: STORE_B, name: "Nome igual" }),
  ]);
  const ordered = context.sortClientWalletStores(rows, AGENCY_A);
  assert.deepEqual(Array.from(ordered, (row) => row.id), [STORE_B, STORE_A, STORE_C]);
  assert.deepEqual(Array.from(rows, (row) => row.id), [STORE_C, STORE_A, STORE_B]);
  assert.equal(ordered[0], rows[2], "o registro deve ser preservado, sem reconstruir identidades pelo nome");
});

test("clientes sem preferência preservam a ordem estável da carteira", () => {
  const context = harness(helperNames);
  context.applyClientWalletOrders([{ agency_id: AGENCY_A, ordered_store_ids: [STORE_B], revision: 1 }]);
  const rows = [{ id: STORE_C }, { id: STORE_A }, { id: STORE_B }, { id: "newest" }];
  assert.deepEqual(Array.from(context.sortClientWalletStores(rows, AGENCY_A), (row) => row.id), [STORE_B, STORE_C, STORE_A, "newest"]);
  assert.deepEqual(Array.from(context.sortClientWalletStores(rows, AGENCY_B), (row) => row.id), rows.map((row) => row.id));
});

test("ranking geral e rankings por agência permanecem independentes para clientes compartilhados", () => {
  const context = harness(helperNames);
  context.applyClientWalletOrders([
    { agency_id: null, ordered_store_ids: [STORE_C, STORE_A, STORE_B], revision: 2 },
    { agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 4 },
    { agency_id: AGENCY_B, ordered_store_ids: [STORE_A, STORE_B], revision: 7 },
  ]);
  const shared = [{ id: STORE_A }, { id: STORE_B }];
  assert.deepEqual(Array.from(context.sortClientWalletStores(shared, AGENCY_A), (row) => row.id), [STORE_B, STORE_A]);
  assert.deepEqual(Array.from(context.sortClientWalletStores(shared, AGENCY_B), (row) => row.id), [STORE_A, STORE_B]);
  assert.deepEqual(Array.from(context.sortClientWalletStores([...shared, { id: STORE_C }], null), (row) => row.id), [STORE_C, STORE_A, STORE_B]);
  assert.equal(context.clientWalletOrderScopeKey(null), "all");
  assert.equal(context.clientWalletOrderScopeKey(AGENCY_A), AGENCY_A);
});

test("carregar preferências de outra sessão substitui o mapa inteiro sem herdar rankings anteriores", () => {
  const context = harness(helperNames);
  context.applyClientWalletOrders([{ agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 9 }]);
  const rows = [{ id: STORE_A }, { id: STORE_B }];
  assert.deepEqual(Array.from(context.sortClientWalletStores(rows, AGENCY_A), (row) => row.id), [STORE_B, STORE_A]);
  context.currentProfile = { id: "different-admin", role: "admin", sessionToken: "session-b" };
  context.applyClientWalletOrders([{ agency_id: AGENCY_B, ordered_store_ids: [STORE_B, STORE_A], revision: 1 }]);
  assert.deepEqual(Array.from(context.sortClientWalletStores(rows, AGENCY_A), (row) => row.id), [STORE_A, STORE_B]);
  assert.equal(context.clientWalletOrders.has(AGENCY_A), false);
  context.applyClientWalletOrders([]);
  assert.equal(context.clientWalletOrders.size, 0);
});

test("escopo de ordenação prioriza agência acessada e conta da agência sobre filtros visuais", () => {
  const context = harness(helperNames, { activeTechnicianContext: { id: AGENCY_A }, mobileAgencySelectionId: AGENCY_B,
    clientAgencyFilter: { value: AGENCY_B } });
  assert.equal(context.getClientWalletOrderAgencyId(), AGENCY_A);
  context.activeTechnicianContext = null;
  context.currentProfile = { id: AGENCY_A, role: "technician" };
  assert.equal(context.getClientWalletOrderAgencyId(), AGENCY_A);
});

test("admin organiza o recorte real da carteira sem tratar filtros especiais como IDs de agência", () => {
  const context = harness(helperNames, { mobileAgencySelectionId: AGENCY_A, clientAgencyFilter: { value: AGENCY_B } });
  assert.equal(context.getClientWalletOrderAgencyId(), AGENCY_A);
  context.mobileAgencySelectionId = "all";
  assert.equal(context.getClientWalletOrderAgencyId(), AGENCY_B);
  for (const filter of ["all", "shared", "unassigned", ""]) {
    context.clientAgencyFilter.value = filter;
    assert.equal(context.getClientWalletOrderAgencyId(), null);
  }
});

test("rótulo da operação identifica o módulo ativo sem renomear Leads e Atendimentos para Prospecção", () => {
  const context = harness(["getClientOperationPresentation"]);
  const labels = { leads: "Leads", prospections: "Prospecção", attendances: "Atendimentos" };
  for (const [module, label] of Object.entries(labels)) {
    const presentation = plain(context.getClientOperationPresentation(module));
    assert.equal(presentation.label, label);
    assert.equal(typeof presentation.icon, "string");
    assert.ok(presentation.icon.length > 0);
  }
});

function editorHarness(overrides = {}) {
  const calls = [];
  const frames = [];
  const stores = [
    { id: STORE_A, name: "Cliente A", username: "a", agencyIds: [AGENCY_A] },
    { id: STORE_B, name: "Cliente B", username: "b", agencyIds: [AGENCY_A, AGENCY_B] },
    { id: STORE_C, name: "Cliente C", username: "c", agencyIds: [AGENCY_B] },
  ];
  const returnFocus = { isConnected: true, focus: () => calls.push(["focus", "trigger"]) };
  const nodes = Object.fromEntries(["clientOrderModal", "clientOrderDescription", "clientOrderList", "clientOrderSave", "clientOrderCancel", "clientOrderStatus"]
    .map((id) => [id, { hidden: true, disabled: false, innerHTML: "", textContent: "", attrs: {},
      setAttribute(name, value) { this.attrs[name] = value; }, removeAttribute(name) { delete this.attrs[name]; },
      focus() { calls.push(["focus", id]); }, classList: { toggle() {} } }]));
  const context = harness([...helperNames, "getClientWalletOrderStores", "isCurrentClientOrderEditor", "openClientOrderEditor",
    "renderClientOrderEditor", "moveClientOrder", "closeClientOrderEditor", "saveClientOrder"], {
    mobileAgencySelectionId: AGENCY_A,
    clientWalletOrdersAvailable: true,
    clientWalletOrdersAccountId: "admin",
    clientOrderEditor: null,
    hasStoreAgencyAccess: (store, id) => store.agencyIds.includes(id),
    getDashboardStores: () => stores,
    isManagedClientWorkspace: () => false,
    firstRow: (value) => Array.isArray(value) ? value[0] : value,
    escapeHtml: (value) => String(value),
    readableError: (error) => error.message,
    syncModalLock: () => calls.push(["modal-lock"]),
    requestAnimationFrame: (callback) => frames.push(callback),
    document: {
      activeElement: returnFocus,
      getElementById: (id) => nodes[id] || null,
      querySelector: () => ({ focus: () => calls.push(["focus", "first-control"]) }),
      querySelectorAll: () => stores.map((store) => ({ dataset: { clientOrderId: store.id },
        querySelector: () => ({ focus: () => calls.push(["focus", store.id]) }) })),
    },
    authenticatedRpc: async (name, args) => {
      calls.push(["rpc", name, plain(args)]);
      return { agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 4 };
    },
    renderStoreList: () => calls.push(["render-list"]),
    showAppNotification: (message, kind) => calls.push(["notification", message, kind]),
    ...overrides,
  });
  context.applyClientWalletOrders([{ agency_id: AGENCY_A, ordered_store_ids: [STORE_A, STORE_B], revision: 3 }]);
  return { context, calls, nodes, frames, stores, returnFocus };
}

test("editor usa a carteira inteira do escopo e move apenas o rascunho sem abrir o cliente", () => {
  const { context, nodes, calls, frames } = editorHarness();
  context.clientWalletSearch = { value: "Cliente B" };
  context.clientAccessFilter = { value: "none" };
  context.openClientOrderEditor();
  assert.equal(nodes.clientOrderModal.hidden, false);
  assert.deepEqual(Array.from(context.clientOrderEditor.ids), [STORE_A, STORE_B], "a busca não deve eliminar clientes da ordem persistida");
  assert.equal(context.clientOrderEditor.revision, 3);
  assert.equal(nodes.clientOrderSave.disabled, true);
  context.moveClientOrder(STORE_B, "up");
  assert.deepEqual(Array.from(context.clientOrderEditor.ids), [STORE_B, STORE_A]);
  assert.deepEqual(Array.from(context.clientWalletOrders.get(AGENCY_A).ordered_store_ids), [STORE_A, STORE_B]);
  assert.equal(nodes.clientOrderSave.disabled, false);
  assert.match(nodes.clientOrderStatus.textContent, /Cliente B: posição 1 de 2/);
  frames.forEach((callback) => callback());
  assert.ok(calls.some((entry) => entry[0] === "focus" && entry[1] === STORE_B));
  assert.equal(calls.some((entry) => entry[0] === "rpc"), false);
  assert.doesNotMatch(nodes.clientOrderList.innerHTML, /data-store-login|data-store-analyze/);
});

test("salvar persiste IDs e revisão no escopo capturado; sucesso atualiza somente esse ranking", async () => {
  const { context, calls, nodes } = editorHarness();
  context.clientWalletOrders.set(AGENCY_B, { agency_id: AGENCY_B, ordered_store_ids: [STORE_C, STORE_B], revision: 8 });
  context.openClientOrderEditor();
  context.moveClientOrder(STORE_B, "up");
  context.mobileAgencySelectionId = AGENCY_B;
  await context.saveClientOrder();
  const rpc = calls.find((entry) => entry[0] === "rpc");
  assert.deepEqual(rpc, ["rpc", "lc_save_client_wallet_order_v1", {
    p_agency_id: AGENCY_A, p_ordered_store_ids: [STORE_B, STORE_A], p_expected_revision: 3,
  }]);
  assert.deepEqual(plain(context.clientWalletOrders.get(AGENCY_A)), { agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 4 });
  assert.equal(context.clientWalletOrders.get(AGENCY_B).revision, 8);
  assert.equal(context.clientOrderEditor, null);
  assert.equal(nodes.clientOrderModal.hidden, true);
  assert.ok(calls.some((entry) => entry[0] === "focus" && entry[1] === "trigger"));
  assert.ok(calls.some((entry) => entry[0] === "render-list"));
});

test("falha de persistência mantém o rascunho e a ordem anterior sem anunciar sucesso", async () => {
  const { context, calls, nodes } = editorHarness({ authenticatedRpc: async () => { throw new Error("Rede indisponível"); } });
  context.openClientOrderEditor();
  context.moveClientOrder(STORE_B, "up");
  const editor = context.clientOrderEditor;
  await context.saveClientOrder();
  assert.equal(context.clientOrderEditor, editor);
  assert.equal(editor.saving, false);
  assert.deepEqual(Array.from(editor.ids), [STORE_B, STORE_A]);
  assert.deepEqual(Array.from(context.clientWalletOrders.get(AGENCY_A).ordered_store_ids), [STORE_A, STORE_B]);
  assert.equal(nodes.clientOrderModal.hidden, false);
  assert.match(nodes.clientOrderStatus.textContent, /Rede indisponível/);
  assert.equal(calls.some((entry) => entry[0] === "render-list" || entry[0] === "notification"), false);
});

test("conflito de revisão recarrega a ordem remota e exige nova revisão sem reenviar o rascunho", async () => {
  const rpcCalls = [];
  const { context, calls, nodes } = editorHarness({ authenticatedRpc: async (name, args) => {
    rpcCalls.push([name, args && plain(args)]);
    if (name === "lc_save_client_wallet_order_v1") throw Object.assign(new Error("conflito"), { code: "40001" });
    return [{ agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 7 }];
  } });
  context.openClientOrderEditor();
  context.moveClientOrder(STORE_B, "up");
  await context.saveClientOrder();
  assert.deepEqual(rpcCalls.map(([name]) => name), ["lc_save_client_wallet_order_v1", "lc_get_client_wallet_orders_v1"]);
  assert.equal(context.clientWalletOrders.get(AGENCY_A).revision, 7);
  assert.equal(context.clientOrderEditor, null);
  assert.equal(nodes.clientOrderModal.hidden, true);
  assert.ok(calls.some((entry) => entry[0] === "notification" && /Organizar novamente/.test(entry[1]) && entry[2] === "error"));
});

test("falha ao recarregar conflito bloqueia nova organização sem sobrescrever o último ranking", async () => {
  const { context, nodes } = editorHarness({ authenticatedRpc: async (name) => {
    if (name === "lc_save_client_wallet_order_v1") throw Object.assign(new Error("conflito"), { code: "40001" });
    throw new Error("offline");
  } });
  context.openClientOrderEditor();
  context.moveClientOrder(STORE_B, "up");
  await context.saveClientOrder();
  assert.equal(context.clientWalletOrdersAvailable, false);
  assert.equal(context.clientWalletOrders.get(AGENCY_A).revision, 3);
  assert.equal(context.clientOrderEditor, null);
  context.openClientOrderEditor();
  assert.equal(nodes.clientOrderModal.hidden, true);
  assert.equal(context.clientOrderEditor, null);
});

test("editor não abre usando preferências de outra conta, acesso de loja ou cliente já aberto", () => {
  for (const overrides of [{ clientWalletOrdersAccountId: "another-admin" },
    { currentProfile: { id: "admin", role: "store", sessionToken: "session-a" } },
    { isManagedClientWorkspace: () => true }]) {
    const { context, nodes } = editorHarness(overrides);
    context.openClientOrderEditor();
    assert.equal(context.clientOrderEditor, null);
    assert.equal(nodes.clientOrderModal.hidden, true);
  }
});

test("resposta atrasada de outra conta ou sessão não publica ordem nem fecha um novo editor", async () => {
  for (const mutation of ["account", "session", "editor"]) {
    let complete;
    const pending = new Promise((resolve) => { complete = resolve; });
    const { context, calls, nodes } = editorHarness({ authenticatedRpc: async () => pending });
    context.openClientOrderEditor();
    context.moveClientOrder(STORE_B, "up");
    const old = context.clientOrderEditor;
    const saving = context.saveClientOrder();
    if (mutation === "account") context.currentProfile = { ...context.currentProfile, id: "other-user" };
    if (mutation === "session") context.currentProfile = { ...context.currentProfile, sessionToken: "new-session" };
    if (mutation === "editor") context.clientOrderEditor = { ...old, saving: false };
    complete({ agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 4 });
    await saving;
    assert.equal(context.clientWalletOrders.get(AGENCY_A).revision, 3);
    assert.equal(calls.some((entry) => entry[0] === "render-list" || entry[0] === "notification"), false);
    assert.equal(nodes.clientOrderModal.hidden, false);
  }
});

test("resposta inválida ou com outra agência não substitui preferências confirmadas", async () => {
  for (const response of [null, { agency_id: AGENCY_B, ordered_store_ids: [STORE_B, STORE_A], revision: 4 },
    { agency_id: AGENCY_A, ordered_store_ids: [STORE_B, STORE_A], revision: 3 }]) {
    const { context } = editorHarness({ authenticatedRpc: async () => response });
    context.openClientOrderEditor();
    context.moveClientOrder(STORE_B, "up");
    await context.saveClientOrder();
    assert.equal(context.clientWalletOrders.get(AGENCY_A).revision, 3);
    assert.match(context.clientOrderEditor.error, /não confirmou/i);
    assert.equal(context.clientOrderEditor.saving, false);
  }
});

test("cancelar descarta o rascunho; salvar sem mudanças e mover além das bordas não enviam RPC", async () => {
  const { context, calls, nodes } = editorHarness();
  context.openClientOrderEditor();
  context.moveClientOrder(STORE_A, "up");
  context.moveClientOrder(STORE_B, "down");
  context.moveClientOrder("unknown", "up");
  context.moveClientOrder(STORE_A, "unexpected");
  await context.saveClientOrder();
  assert.equal(calls.some((entry) => entry[0] === "rpc"), false);
  context.moveClientOrder(STORE_B, "up");
  context.closeClientOrderEditor();
  assert.equal(nodes.clientOrderModal.hidden, true);
  assert.deepEqual(Array.from(context.clientWalletOrders.get(AGENCY_A).ordered_store_ids), [STORE_A, STORE_B]);
});
