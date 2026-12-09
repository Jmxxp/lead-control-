"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const appSource = readFileSync(require.resolve("../../assets/js/app.js"), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function functionSource(name) {
  const start = appSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `função ${name} deve existir para testar o fluxo real`);
  const remaining = appSource.slice(start);
  const next = remaining.slice(1).search(/^(?:async )?function \w+\(/m);
  return next < 0 ? remaining : remaining.slice(0, next + 1);
}

function harness(names, dependencies = {}) {
  const context = {
    currentProfile: { role: "admin", id: "admin" },
    activeTechnicianContext: null,
    activeStoreContext: null,
    isManagedClientWorkspace: () => false,
    stores: [{ id: "store", name: "Loja", username: "loja" }],
    technicians: [{ id: "agency", fullName: "Agência", username: "agencia" }],
    firstRow: (value) => Array.isArray(value) ? value[0] : value,
    ...dependencies,
  };
  vm.createContext(context);
  vm.runInContext(names.map(functionSource).join("\n"), context, { filename: "assets/js/app.js" });
  return context;
}

function deletionHarness(dependencies = {}) {
  const calls = [];
  const context = harness(["confirmDeleteManagedAccount", "deleteManagedAccount"], {
    activeSystemModule: "leads",
    authenticatedRpc: async (name, args) => { calls.push({ name, args: plain(args) }); },
    refreshRemoteState: async () => { calls.push("refresh"); },
    renderAll: () => { calls.push("render"); },
    showAppNotification: (...args) => { calls.push({ notification: args }); },
    readableError: (error) => error.message,
    openConfirmModal: (options) => { context.confirmation = options; },
    ...dependencies,
  });
  return { context, calls };
}

function control() {
  return {
    hidden: false, disabled: false, textContent: "", innerHTML: "", attributes: {},
    classList: { toggle() {} },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}

function loginHarness(dependencies = {}) {
  const calls = [];
  const context = harness(["syncManagedAccountLoginControl", "handleManagedAccountLoginToggle"], {
    stores: [{ id: "store", name: "Loja", loginBlocked: false }],
    technicians: [{ id: "agency", fullName: "Agência", loginBlocked: true }],
    accountLoginStatusAvailable: true,
    managedAccountLoginBusy: false,
    managedAccountSaving: false,
    managedAccountType: { value: "store" },
    managedAccountId: { value: "store" },
    managedAccountModal: { hidden: false },
    managedAccountForm: {},
    managedAccountName: { value: "Nome ainda não salvo" },
    managedAccountLoginField: control(),
    managedAccountLoginStatus: control(),
    managedAccountLoginHelp: control(),
    managedAccountLoginToggle: control(),
    clearManagedAccountMessage() {},
    showManagedAccountMessage: (...args) => { calls.push({ message: args }); },
    showAppNotification: (...args) => { calls.push({ notification: args }); },
    setFormBusy: (_form, busy) => { calls.push({ busy }); },
    syncManagedStoreEntitlementQuotas() {},
    readableError: (error) => error.message,
    renderAll: () => { calls.push("render"); },
    authenticatedRpc: async (name, args) => {
      calls.push({ name, args: plain(args) });
      return { account_type: args.p_account_type, account_id: args.p_account_id, login_blocked: args.p_blocked };
    },
    ...dependencies,
  });
  return { context, calls };
}

test("bloqueio de login só aparece para o Admin fora do contexto de agência", () => {
  for (const [role, activeTechnicianContext, type, expectedHidden] of [
    ["admin", null, "store", false], ["admin", null, "technician", false],
    ["technician", null, "store", true], ["store", null, "store", true],
    ["admin", { id: "agency" }, "store", true], ["admin", null, "admin", true],
  ]) {
    const { context } = loginHarness({ currentProfile: { role }, activeTechnicianContext });
    context.managedAccountType.value = type;
    context.managedAccountId.value = type === "technician" ? "agency" : "store";
    context.syncManagedAccountLoginControl();
    assert.equal(context.managedAccountLoginField.hidden, expectedHidden);
  }
});

test("status de login ausente não é apresentado como liberado e impede alteração", async () => {
  for (const dependencies of [
    { accountLoginStatusAvailable: false },
    { stores: [{ id: "store", loginBlocked: null }] },
    { stores: [] },
  ]) {
    const { context, calls } = loginHarness(dependencies);
    context.syncManagedAccountLoginControl();
    assert.equal(context.managedAccountLoginToggle.disabled, true);
    assert.equal(context.managedAccountLoginStatus.textContent, "Status do login indisponível");
    await context.handleManagedAccountLoginToggle();
    assert.deepEqual(calls, []);
  }
});

test("bloquear loja ou desbloquear agência envia o destino e estado corretos sem perder o formulário", async () => {
  for (const [type, id, blocked] of [["store", "store", true], ["technician", "agency", false]]) {
    const { context, calls } = loginHarness();
    context.managedAccountType.value = type;
    context.managedAccountId.value = id;
    await context.handleManagedAccountLoginToggle();
    assert.deepEqual(calls.filter((call) => call.name), [{
      name: "lc_set_account_login_blocked",
      args: { p_account_type: type, p_account_id: id, p_blocked: blocked },
    }]);
    const record = (type === "store" ? context.stores : context.technicians)[0];
    assert.equal(record.loginBlocked, blocked);
    assert.equal(context.managedAccountName.value, "Nome ainda não salvo");
    assert.equal(context.managedAccountModal.hidden, false);
    assert.equal(context.managedAccountLoginBusy, false);
    assert.equal(context.managedAccountLoginToggle.disabled, false);
    assert.equal(context.managedAccountLoginStatus.textContent, blocked ? "Login bloqueado" : "Login liberado");
    assert.match(context.managedAccountLoginToggle.innerHTML, blocked ? /Desbloquear login/ : /Bloquear login/);
    assert.ok(calls.includes("render"));
  }
});

test("execução do bloqueio rejeita outro papel, contexto de agência, modal fechado e tipo inválido", async () => {
  for (const dependencies of [
    { currentProfile: { role: "technician" } },
    { currentProfile: { role: "store" } },
    { activeTechnicianContext: { id: "agency" } },
    { managedAccountModal: { hidden: true } },
    { managedAccountType: { value: "admin" } },
  ]) {
    const { context, calls } = loginHarness(dependencies);
    await context.handleManagedAccountLoginToggle();
    assert.deepEqual(calls, []);
  }
});

test("requisição pendente desabilita o botão e impede uma segunda alteração concorrente", async () => {
  let resolveRequest;
  let requests = 0;
  const { context } = loginHarness({
    authenticatedRpc: () => {
      requests += 1;
      return new Promise((resolve) => { resolveRequest = resolve; });
    },
  });
  const pending = context.handleManagedAccountLoginToggle();
  assert.equal(context.managedAccountLoginBusy, true);
  assert.equal(context.managedAccountLoginToggle.disabled, true);
  assert.equal(context.managedAccountLoginField.attributes["aria-busy"], "true");
  await context.handleManagedAccountLoginToggle();
  assert.equal(requests, 1);
  resolveRequest([{ account_type: "store", account_id: "store", login_blocked: true }]);
  await pending;
  assert.equal(context.stores[0].loginBlocked, true);
  assert.equal(context.managedAccountLoginBusy, false);
  assert.equal(context.managedAccountLoginToggle.disabled, false);
  assert.equal(context.managedAccountLoginField.attributes["aria-busy"], "false");
});

test("resposta do bloqueio atualiza a linha corrente após uma atualização da lista", async () => {
  for (const [type, id, previous, expected] of [["store", "store", false, true], ["technician", "agency", true, false]]) {
    let resolveRequest;
    const { context } = loginHarness({
      authenticatedRpc: () => new Promise((resolve) => { resolveRequest = resolve; }),
    });
    context.managedAccountType.value = type;
    context.managedAccountId.value = id;
    const pending = context.handleManagedAccountLoginToggle();
    const freshRecord = { id, loginBlocked: previous };
    if (type === "store") context.stores = [freshRecord];
    else context.technicians = [freshRecord];
    resolveRequest({ account_type: type, account_id: id, login_blocked: expected });
    await pending;
    assert.equal(freshRecord.loginBlocked, expected);
    assert.equal(context.managedAccountLoginStatus.textContent, expected ? "Login bloqueado" : "Login liberado");
  }
});

test("resposta tardia do bloqueio não altera a nova sessão nem libera seu formulário", async () => {
  for (const reject of [false, true]) {
    let finishRequest;
    const { context, calls } = loginHarness({
      currentProfile: { role: "admin", id: "admin", sessionToken: "old-session" },
      authenticatedRpc: () => new Promise((resolve, rejectRequest) => {
        finishRequest = () => reject
          ? rejectRequest(new Error("Erro da sessão antiga"))
          : resolve({ account_type: "store", account_id: "store", login_blocked: true });
      }),
    });
    const pending = context.handleManagedAccountLoginToggle();
    context.currentProfile = { role: "admin", id: "admin", sessionToken: "new-session" };
    context.stores = [{ id: "store", loginBlocked: false }];
    finishRequest();
    await pending;
    assert.equal(context.stores[0].loginBlocked, false);
    assert.equal(context.managedAccountLoginBusy, true, "o pedido antigo não pode limpar a operação da nova sessão");
    assert.deepEqual(calls, [{ busy: true }]);
  }
});

test("salvamento pendente impede fechar, trocar de conta, duplicar o envio ou bloquear login", async () => {
  let rejectRequest;
  const requests = [];
  const { context } = loginHarness({
    managedAccountType: { value: "technician" },
    managedAccountId: { value: "agency" },
    managedAccountNick: { value: "agencia" },
    managedAccountPassword: { value: "" },
    managedAccountLimit: { value: "5" },
    managedAccountProspectionLimit: { value: "2" },
    managedAccountAvatar: { files: [] },
    normalizeNick: (value) => value,
    avatarFileToDataUrl: async () => null,
    includesGoodMorningSellerInPremium: () => true,
    authenticatedRpc: (name) => {
      requests.push(name);
      return new Promise((_resolve, reject) => { rejectRequest = reject; });
    },
  });
  vm.runInContext([
    "handleManagedAccountSubmit", "openManagedAccountModal", "closeManagedAccountModal",
  ].map(functionSource).join("\n"), context);
  const event = { preventDefault() {} };
  const pending = context.handleManagedAccountSubmit(event);
  await Promise.resolve();
  assert.equal(context.managedAccountSaving, true);
  context.syncManagedAccountLoginControl();
  assert.equal(context.managedAccountLoginToggle.disabled, true);
  context.closeManagedAccountModal();
  context.openManagedAccountModal("store", "store");
  await context.handleManagedAccountSubmit(event);
  await context.handleManagedAccountLoginToggle();
  assert.equal(context.managedAccountModal.hidden, false);
  assert.equal(context.managedAccountType.value, "technician");
  assert.equal(context.managedAccountId.value, "agency");
  assert.deepEqual(requests, ["lc_update_technician_with_feature_plan"]);
  rejectRequest(new Error("Não foi possível salvar"));
  await pending;
  assert.equal(context.managedAccountSaving, false);
  assert.equal(context.managedAccountLoginToggle.disabled, false);
  assert.equal(context.managedAccountModal.hidden, false);
});

test("erro no bloqueio não altera o status local e permite tentar novamente", async () => {
  const { context, calls } = loginHarness({
    authenticatedRpc: async () => { throw new Error("Apenas o Admin pode bloquear logins."); },
  });
  await context.handleManagedAccountLoginToggle();
  assert.equal(context.stores[0].loginBlocked, false);
  assert.equal(context.managedAccountLoginBusy, false);
  assert.equal(context.managedAccountLoginToggle.disabled, false);
  assert.equal(context.managedAccountLoginStatus.textContent, "Login liberado");
  assert.deepEqual(calls.filter((call) => call.message), [{ message: ["Apenas o Admin pode bloquear logins."] }]);
  assert.equal(calls.some((call) => call.notification || call === "render"), false);
});

test("resposta de outra conta ou status divergente não confirma bloqueio na tela", async () => {
  for (const response of [
    { account_type: "store", account_id: "other-store", login_blocked: true },
    { account_type: "technician", account_id: "store", login_blocked: true },
    { account_type: "store", account_id: "store", login_blocked: false },
    null,
  ]) {
    const { context, calls } = loginHarness({ authenticatedRpc: async () => response });
    await context.handleManagedAccountLoginToggle();
    assert.equal(context.stores[0].loginBlocked, false);
    assert.equal(context.managedAccountLoginBusy, false);
    assert.equal(calls.some((call) => call.notification || call === "render"), false);
    assert.match(calls.find((call) => call.message).message[0], /Não foi possível confirmar/);
  }
});

test("recarregar status mantém agência e loja separadas e limpa valores que não vieram do banco", () => {
  const context = harness(["applyAccountLoginStatuses"], {
    stores: [{ id: "same-id", loginBlocked: false }, { id: "absent", loginBlocked: true }],
    technicians: [{ id: "same-id", loginBlocked: true }],
    accountLoginStatusAvailable: false,
  });
  context.applyAccountLoginStatuses([
    { account_type: "store", account_id: "same-id", login_blocked: true },
    { account_type: "technician", account_id: "same-id", login_blocked: false },
  ]);
  assert.equal(context.accountLoginStatusAvailable, true);
  assert.equal(context.stores[0].loginBlocked, true);
  assert.equal(context.stores[1].loginBlocked, null);
  assert.equal(context.technicians[0].loginBlocked, false);
  context.applyAccountLoginStatuses(null);
  assert.equal(context.accountLoginStatusAvailable, false);
  assert.ok([...context.stores, ...context.technicians].every((record) => record.loginBlocked === null));
});

test("atualizar dados dentro de uma agência preserva os status disponíveis ao retornar ao Admin", async () => {
  const requests = [];
  const { context } = loginHarness({
    currentProfile: { role: "admin", id: "admin", sessionToken: "session" },
    activeTechnicianContext: { id: "agency" },
    clientWalletOrdersAccountId: "admin",
    clientWalletOrdersAvailable: false,
    clientWalletOrders: new Map(),
    applyClientWalletOrders() {},
    activeStoreContext: null,
    selectedAnalyticsStoreId: "",
    getConfigurationStoreId: () => null,
    isMissingRpcError: () => false,
    applyStoreAgencyAccesses() {},
    applyOptionRows() {},
    applyCustomCategoryRows() {},
    applyCategoryLabelRows() {},
    applyProspectionEntitlements() {},
    applyLegalAcceptanceOverview() {},
    applyProfileAvatars() {},
    mapLeadRow: (row) => row,
    authenticatedRpc: async (name) => {
      requests.push(name);
      if (name === "lc_list_stores") return [{ id: "store", name: "Loja" }];
      if (name === "lc_list_technicians") return [{ id: "agency", full_name: "Agência" }];
      if (name === "lc_list_account_login_statuses") return [
        { account_type: "store", account_id: "store", login_blocked: true },
        { account_type: "technician", account_id: "agency", login_blocked: false },
      ];
      return [];
    },
  });
  vm.runInContext([
    "refreshRemoteState", "mapStoreRow", "mapTechnicianRow", "applyAccountLoginStatuses",
  ].map(functionSource).join("\n"), context);
  await context.refreshRemoteState();
  assert.ok(requests.includes("lc_list_account_login_statuses"));
  assert.equal(context.accountLoginStatusAvailable, true);
  context.activeTechnicianContext = null;
  context.syncManagedAccountLoginControl();
  assert.equal(context.managedAccountLoginField.hidden, false);
  assert.equal(context.managedAccountLoginToggle.disabled, false);
  assert.equal(context.managedAccountLoginStatus.textContent, "Login bloqueado");
});

test("exclusão só pode ser confirmada pelo Admin fora do contexto de agência", () => {
  for (const [role, activeTechnicianContext] of [
    ["store", null], ["technician", null], ["admin", { id: "agency" }],
  ]) {
    const { context, calls } = deletionHarness({ currentProfile: { role }, activeTechnicianContext });
    context.confirmDeleteManagedAccount("store", "store");
    context.confirmDeleteManagedAccount("technician", "agency");
    assert.equal(context.confirmation, undefined);
    assert.deepEqual(calls, []);
  }
});

test("a execução da exclusão também rejeita outra função, contexto de agência e tipo inválido", async () => {
  for (const [role, activeTechnicianContext, type] of [
    ["store", null, "store"], ["technician", null, "technician"],
    ["admin", { id: "agency" }, "store"], ["admin", null, "admin"],
  ]) {
    const { context, calls } = deletionHarness({ currentProfile: { role }, activeTechnicianContext });
    await context.deleteManagedAccount(type, "store");
    assert.deepEqual(calls, []);
  }
});

test("excluir loja ou agência usa uma única RPC e atualiza a lista após sucesso", async () => {
  for (const [type, id, rpc, args, notification] of [
    ["store", "store", "lc_delete_store_permanently", { p_store_id: "store" }, "Cliente excluído permanentemente"],
    ["technician", "agency", "lc_delete_agency_account", { p_agency_id: "agency" }, "Agência excluída"],
  ]) {
    const { context, calls } = deletionHarness();
    context.confirmDeleteManagedAccount(type, id);
    assert.ok(context.confirmation);
    assert.deepEqual(calls, [], "abrir confirmação não pode excluir o login");
    await context.confirmation.action();
    assert.deepEqual(calls, [
      { name: rpc, args }, "refresh", "render", { notification: [notification] },
    ], "a exclusão não exige alterações separadas dos acessos");
  }
});

test("falha ao excluir preserva a lista e mostra a causa retornada pelo banco", async () => {
  const calls = [];
  const { context } = deletionHarness({
    authenticatedRpc: async (name) => { calls.push(name); throw new Error("Histórico pendente"); },
    refreshRemoteState: async () => { calls.push("refresh"); },
    renderAll: () => { calls.push("render"); },
    showAppNotification: (...args) => { calls.push(args); },
  });
  await context.deleteManagedAccount("technician", "agency");
  assert.deepEqual(calls, ["lc_delete_agency_account", ["Histórico pendente", "error"]]);
});
