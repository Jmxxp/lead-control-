"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/prospections.js"), "utf8");
const marker = "  window.ProspectionsModule = {";

function setup({ role = "store", selected = "store-1", editing = "", records = [], configured = [] } = {}) {
  const hooks = {};
  const listeners = {};
  const calls = [];
  const root = { addEventListener(name, listener) { listeners[name] = listener; }, querySelector() { return null; } };
  const instrumented = source.replace(marker, `
    Object.assign(window.__testHooks, {
      saveProspect, prospectFormMarkup,
      setSaveContext(context) {
        bridge = context.bridge;
        selectedStoreId = context.selectedStoreId;
        editingId = context.editingId;
        prospects = context.records;
        professionals = context.professionals;
      },
    });
  ${marker}`);
  vm.runInNewContext(instrumented, {
    FormData: class {
      constructor(form) { this.values = form.values; }
      get(key) { return this.values[key] ?? null; }
      getAll(key) { return this.values[key] || []; }
    },
    document: { querySelector(selector) { return selector === "#prospectionView" ? root : null; }, addEventListener() {} },
    window: { __testHooks: hooks, addEventListener() {} },
  }, { filename: "prospections.js" });
  hooks.setSaveContext({
    selectedStoreId: selected,
    editingId: editing,
    records,
    professionals: configured,
    bridge: {
      profile: { role, storeId: "store-1" },
      notify() {},
      async rpc(name, payload) {
        calls.push({ name, payload });
        return name === "lc_upsert_prospection" ? "saved-id" : [];
      },
    },
  });
  function form(values = {}, { noRadio = false } = {}) {
    const attributes = new Map();
    const focus = [];
    const picker = {
      setAttribute(key, value) { attributes.set(key, value); },
      removeAttribute(key) { attributes.delete(key); },
      focus() { focus.push("picker"); },
    };
    const feedback = { textContent: "" };
    const radio = { name: "professionalId", focus() { focus.push("radio"); }, closest() { return result; } };
    const result = {
      values: { name: "Cliente", prospectId: editing, tags: [], ...values },
      querySelector(selector) {
        if (selector === "[data-prospection-professional-picker]") return picker;
        if (selector === "#prospectionProfessionalMessage") return feedback;
        if (selector === 'input[name="professionalId"]:not(:disabled)') return noRadio ? null : radio;
        return null;
      },
      attributes, focus, feedback, radio,
    };
    return result;
  }
  return { hooks, listeners, calls, form };
}

const professional = (id, overrides = {}) => ({ id, storeId: "store-1", name: id, active: true, ...overrides });
const prospect = (id, overrides = {}) => ({ id, storeId: "store-1", professionalId: "ana", professionalName: "Ana", tagValues: [], ...overrides });
const upserts = (calls) => calls.filter((call) => call.name === "lc_upsert_prospection");

test("cadastro sem responsável falha antes de qualquer RPC e informa o campo acessível", async () => {
  const { hooks, calls, form } = setup({ configured: [professional("ana")] });
  const input = form();
  assert.equal(await hooks.saveProspect(input), false);
  assert.equal(calls.length, 0);
  assert.match(input.feedback.textContent, /Selecione o profissional responsável/);
  assert.equal(input.attributes.get("aria-invalid"), "true");
  assert.deepEqual(input.focus, ["radio"]);
});

test("cadastro sem profissionais disponíveis informa o erro e foca o grupo", async () => {
  const { hooks, calls, form } = setup();
  const input = form({}, { noRadio: true });
  assert.equal(await hooks.saveProspect(input), false);
  assert.equal(calls.length, 0);
  assert.deepEqual(input.focus, ["picker"]);
});

test("IDs desconhecidos, inativos ou de outro cliente não chegam à API", async () => {
  for (const id of ["unknown", "archived", "foreign"]) {
    const { hooks, calls, form } = setup({ configured: [professional("ana"), professional("archived", { active: false }), professional("foreign", { storeId: "store-2" })] });
    assert.equal(await hooks.saveProspect(form({ professionalId: id })), false);
    assert.equal(calls.length, 0, id);
  }
});

test("responsável ativo da mesma loja gera um único cadastro com vínculo explícito", async () => {
  const { hooks, calls, form } = setup({ configured: [professional("ana")] });
  const input = form({ professionalId: "ana", notes: "Contato inicial" });
  assert.equal(await hooks.saveProspect(input), true);
  assert.equal(upserts(calls).length, 1);
  assert.equal(upserts(calls)[0].payload.p_professional_id, "ana");
  assert.equal(upserts(calls)[0].payload.p_store_id, "store-1");
  assert.equal(upserts(calls)[0].payload.p_prospection_id, null);
});

test("agência usa o cliente selecionado e não admite responsável de outra loja", async () => {
  const { hooks, calls, form } = setup({ role: "technician", selected: "store-2", configured: [professional("ana"), professional("bia", { storeId: "store-2" })] });
  assert.equal(await hooks.saveProspect(form({ professionalId: "ana" })), false);
  assert.equal(calls.length, 0);
  assert.equal(await hooks.saveProspect(form({ professionalId: "bia" })), true);
  assert.equal(upserts(calls)[0].payload.p_store_id, "store-2");
  assert.equal(upserts(calls)[0].payload.p_professional_id, "bia");
});

test("edição preserva responsável histórico inativo ou omitido da configuração", async () => {
  for (const configured of [[professional("ana", { active: false })], []]) {
    const { hooks, calls, form } = setup({ editing: "prospect-1", records: [prospect("prospect-1")], configured });
    assert.equal(await hooks.saveProspect(form({ professionalId: "ana", notes: "Telefone revisado" })), true);
    assert.equal(upserts(calls)[0].payload.p_professional_id, "ana");
    assert.equal(upserts(calls)[0].payload.p_prospection_id, "prospect-1");
  }
});

test("edição não pode limpar responsável nem trocar para um inativo", async () => {
  for (const selected of ["", "other-archived"]) {
    const { hooks, calls, form } = setup({ editing: "prospect-1", records: [prospect("prospect-1")], configured: [professional("ana", { active: false }), professional("other-archived", { active: false })] });
    assert.equal(await hooks.saveProspect(form({ professionalId: selected })), false);
    assert.equal(calls.length, 0);
  }
});

test("legado sem vínculo exige seleção ativa e não herda responsável pelo nome", async () => {
  const { hooks, calls, form } = setup({ editing: "legacy", records: [prospect("legacy", { professionalId: "", professionalName: "Ana" })], configured: [professional("ana")] });
  assert.equal(await hooks.saveProspect(form()), false);
  assert.equal(calls.length, 0);
  assert.equal(await hooks.saveProspect(form({ professionalId: "ana" })), true);
  assert.equal(upserts(calls)[0].payload.p_professional_id, "ana");
});

test("registro ou vínculo histórico de outro cliente não autoriza edição", async () => {
  const fixtures = [
    { record: prospect("prospect-1", { storeId: "store-2" }), configured: [professional("ana")] },
    { record: prospect("prospect-1"), configured: [professional("ana", { storeId: "store-2", active: false })] },
  ];
  for (const fixture of fixtures) {
    const { hooks, calls, form } = setup({ editing: "prospect-1", records: [fixture.record], configured: fixture.configured });
    assert.equal(await hooks.saveProspect(form({ professionalId: "ana" })), false);
    assert.equal(calls.length, 0);
  }
});

test("validação nativa usa a mesma mensagem e a correção limpa o erro", () => {
  const { listeners, form } = setup();
  const input = form();
  let prevented = false;
  listeners.invalid({ target: input.radio, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(input.attributes.get("aria-invalid"), "true");
  assert.deepEqual(input.focus, ["radio"]);
  listeners.change({ target: input.radio });
  assert.equal(input.attributes.has("aria-invalid"), false);
  assert.equal(input.feedback.textContent, "");
});

test("formulário mantém o arquivado apenas na edição de seu próprio registro", () => {
  const editing = setup({ editing: "prospect-1", records: [prospect("prospect-1")], configured: [professional("bia")] });
  const markup = editing.hooks.prospectFormMarkup("store-1");
  assert.match(markup, /value="ana" checked required/);
  assert.match(markup, /Ana \(arquivado\)/);
  assert.match(markup, /aria-required="true"/);
  const creating = setup({ configured: [professional("bia"), professional("ana", { active: false })] });
  assert.doesNotMatch(creating.hooks.prospectFormMarkup("store-1"), /value="ana"/);
});
