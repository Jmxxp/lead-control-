"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/attendances.js"), "utf8");
const anaId = "11111111-1111-4111-8111-111111111111";
const biaId = "22222222-2222-4222-8222-222222222222";
const plain = (value) => JSON.parse(JSON.stringify(value));

class AnalysisRoot {
  constructor() {
    this.isConnected = true;
    this.innerHTML = "";
    this.handlers = {};
    this.attributes = new Map();
    this.classList = { add() {}, remove() {} };
  }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  removeEventListener(name) { delete this.handlers[name]; }
  replaceChildren() { this.innerHTML = ""; }
  querySelector() { return null; }
  contains(element) { return Boolean(element); }
}

function control(attribute, value = "", dataset = {}) {
  return {
    value,
    dataset,
    closest(selectors) {
      return selectors.split(",").some((selector) => selector.trim() === `[${attribute}]`) ? this : null;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(args) {
  const name = args.p_professional_id === anaId ? "Ana" : args.p_professional_id === biaId ? "Bia" : args.p_professional_name;
  const count = args.p_link_status === "lead" ? 3 : args.p_tag === "purchase" ? 7 : name === "Ana" ? 45 : name === "Bia" ? 60 : 350;
  const metrics = { total: count, budgets: 0, purchases: count, other: 0, attendance_conversion: 100, revenue: count * 500, ticket: 500, unique_customers: count };
  const professionals = (name ? [[args.p_professional_id || anaId, name, count]] : [[anaId, "Ana", 150], [biaId, "Bia", 200]]).map(([professional_id, professional_name, total]) => ({
    professional_id, name: professional_name, total, purchases: total, budgets: 0, other: 0, attendance_conversion: 100, revenue: total * 500,
  }));
  return { name, count, metrics, professionals };
}

function harness({ analysisResponse } = {}) {
  const root = new AnalysisRoot();
  const calls = [];
  const notices = [];
  const timers = new Map();
  const downloads = [];
  let timerId = 0;
  let exportedBlob;
  const document = {
    activeElement: null,
    body: { appendChild() {} },
    createElement() {
      const link = { click() { downloads.push(link.download); }, remove() {} };
      return link;
    },
  };
  const window = {
    document,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source, {
    window, document, Element: AnalysisRoot, Blob,
    URL: { createObjectURL(blob) { exportedBlob = blob; return "blob:analysis"; }, revokeObjectURL() {} },
  });
  const bridge = {
    profile: { role: "admin" },
    stores: [{ id: "store-a", name: "Ótica Centro", attendance_enabled: true }],
    notify(...args) { notices.push(args); },
    async rpc(name, args) {
      calls.push({ name, args: plain(args) });
      if (name === "lc_get_attendance_workspace") return { store_id: "store-a", professionals: [{ id: anaId, name: "Ana" }, { id: biaId, name: "Bia" }] };
      const data = fixture(args);
      if (name === "lc_get_attendance_analysis_v1") {
        const response = { store_id: "store-a", metrics: data.metrics, professionals: data.professionals };
        return analysisResponse ? analysisResponse(args, response) : response;
      }
      assert.equal(name, "lc_list_attendances_v4");
      const length = Math.min(args.p_limit, Math.max(data.count - args.p_offset, 0));
      return {
        store_id: "store-a", total: data.count, has_more: args.p_offset + length < data.count,
        items: Array.from({ length }, (_, index) => ({
          id: `${args.p_offset + index}`, store_id: "store-a", professional_id: args.p_professional_id || anaId,
          professional_name: data.name || "Ana", customer_name: `${data.name || "Cliente"} ${index + 1}`,
          attended_at: "2026-12-08T12:00:00-03:00", tag: "purchase", purchase_value: 500,
        })),
      };
    },
  };
  return {
    root, calls, notices, timers, downloads, document,
    mount: () => window.AttendancesModule.renderEmbeddedAnalysis({ root, bridge, storeId: "store-a" }),
    click: (element) => root.handlers.click({ target: element }),
    change: (element) => root.handlers.change({ target: element }),
    input: (element) => root.handlers.input({ target: element }),
    async csv() { return exportedBlob?.text(); },
  };
}

test("análise mostra filtros antes dos indicadores, dados completos e exportação após o detalhamento", async () => {
  const app = harness();
  await app.mount();
  const html = app.root.innerHTML;
  assert.ok(html.indexOf('class="attendance-analysis-controls"') < html.indexOf("data-attendance-analysis-kpis"));
  assert.ok(html.indexOf("data-attendance-analysis-export") > html.indexOf("data-attendance-analysis-list"));
  assert.match(html, /<small>Clientes atendidos<\/small><strong>350<\/strong>/);
  assert.equal((html.match(/class="attendance-record is-compact"/g) || []).length, 20);
  assert.match(html, /<button class="attendance-professional-row" type="button"[^>]+aria-pressed="false"/);
  assert.match(html, /aria-label="Analisar atendimentos de Ana"/);
});

test("clicar vendedor filtra indicadores, lista e exportação por ID e Todos mantém período e demais filtros", async () => {
  const app = harness();
  await app.mount();
  await app.click(control("data-attendance-analysis-professional", "", { attendanceAnalysisProfessional: "Ana", attendanceAnalysisProfessionalId: anaId }));
  assert.match(app.root.innerHTML, /<small>Clientes atendidos<\/small><strong>45<\/strong>/);
  assert.match(app.root.innerHTML, /attendance-professional-row is-selected[^>]+aria-pressed="true"/);
  assert.match(app.root.innerHTML, /Atendimentos de Ana/);
  assert.match(app.root.innerHTML, /Limpar filtro de Ana e ver todos os vendedores/);
  const [list, metrics] = app.calls.slice(-2);
  assert.equal(list.args.p_professional_id, anaId);
  assert.equal(metrics.args.p_professional_id, anaId);
  assert.equal(metrics.args.p_professional_name, null);
  assert.deepEqual(Object.fromEntries(Object.entries(list.args).filter(([key]) => !["p_limit", "p_offset"].includes(key))), metrics.args);

  await app.change(control("data-attendance-embedded-period", "custom"));
  await app.change(control("data-attendance-analysis-date", "2026-11-01", { attendanceAnalysisDate: "start" }));
  await app.change(control("data-attendance-analysis-date", "2026-11-30", { attendanceAnalysisDate: "end" }));
  await app.change(control("data-attendance-analysis-filter", "purchase", { attendanceAnalysisFilter: "tag" }));
  await app.change(control("data-attendance-analysis-filter", "lead", { attendanceAnalysisFilter: "link" }));
  assert.match(app.root.innerHTML, /<small>Clientes atendidos<\/small><strong>3<\/strong>/);
  await app.click(control("data-attendance-analysis-export"));
  const exportCall = app.calls.at(-1);
  assert.equal(exportCall.args.p_professional_id, anaId);
  assert.equal(exportCall.args.p_start_date, "2026-11-01");
  assert.equal(exportCall.args.p_end_date, "2026-11-30");
  assert.equal(exportCall.args.p_tag, "purchase");
  assert.equal(exportCall.args.p_link_status, "lead");
  assert.equal(app.downloads.length, 1);
  const csv = await app.csv();
  assert.match(csv, /Vendedor: Ana/);
  assert.match(csv, /01\/11\/2026 a 30\/11\/2026/);
  assert.match(csv, /"Clientes atendidos";"3"/);

  await app.click(control("data-attendance-analysis-professional-clear"));
  const cleared = app.calls.at(-1).args;
  assert.equal(cleared.p_professional_id, null);
  assert.equal(cleared.p_professional_name, null);
  assert.equal(cleared.p_start_date, "2026-11-01");
  assert.equal(cleared.p_end_date, "2026-11-30");
  assert.equal(cleared.p_tag, "purchase");
  assert.equal(cleared.p_link_status, "lead");
  assert.match(app.root.innerHTML, /Todos os vendedores · Compra · Somente Lead/);
});

test("uma resposta antiga não sobrescreve o vendedor selecionado mais recentemente", async () => {
  const pending = deferred();
  const app = harness({ analysisResponse: (args, response) => args.p_professional_id === anaId ? pending.promise : response });
  await app.mount();
  const oldRequest = app.click(control("data-attendance-analysis-professional", "", { attendanceAnalysisProfessional: "Ana", attendanceAnalysisProfessionalId: anaId }));
  await app.click(control("data-attendance-analysis-professional", "", { attendanceAnalysisProfessional: "Bia", attendanceAnalysisProfessionalId: biaId }));
  const latest = app.root.innerHTML;
  assert.match(latest, /Atendimentos de Bia/);
  assert.match(latest, /<small>Clientes atendidos<\/small><strong>60<\/strong>/);
  pending.resolve({ store_id: "store-a", metrics: { total: 999 }, professionals: [] });
  await oldRequest;
  assert.equal(app.root.innerHTML, latest);
});

test("busca invalida respostas pendentes antes do debounce e preserva o vendedor", async () => {
  const pending = deferred();
  const app = harness({ analysisResponse: (args, response) => args.p_professional_id === anaId && !args.p_search ? pending.promise : response });
  await app.mount();
  const before = app.root.innerHTML;
  const request = app.click(control("data-attendance-analysis-professional", "", { attendanceAnalysisProfessional: "Ana", attendanceAnalysisProfessionalId: anaId }));
  app.input(control("data-attendance-analysis-search", "OS 123"));
  pending.resolve({ store_id: "store-a", metrics: { total: 999 }, professionals: [] });
  await request;
  assert.equal(app.root.innerHTML, before);
  const [timerId, search] = [...app.timers][0];
  app.timers.delete(timerId);
  await search();
  assert.equal(app.calls.at(-1).args.p_search, "OS 123");
  assert.equal(app.calls.at(-1).args.p_professional_id, anaId);
  assert.match(app.root.innerHTML, /Busca: OS 123/);
  assert.doesNotMatch(app.root.innerHTML, /<strong>999<\/strong>/);
});

test("exportação aguarda os 420ms da busca e as novas métricas antes de gerar o CSV", async () => {
  const pending = deferred();
  const app = harness({ analysisResponse: (args, response) => args.p_search ? pending.promise : response });
  await app.mount();
  const before = app.calls.length;
  app.input(control("data-attendance-analysis-search", "OS 123"));
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.calls.length, before);
  assert.equal(app.downloads.length, 0);
  assert.match(app.notices.at(-1)[0], /Aguarde a atualização da análise/);

  const [timerId, search] = [...app.timers][0];
  app.timers.delete(timerId);
  const loading = search();
  const loadingCalls = app.calls.length;
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.calls.length, loadingCalls);
  assert.equal(app.downloads.length, 0);
  pending.resolve({ store_id: "store-a", metrics: fixture({}).metrics, professionals: fixture({}).professionals });
  await loading;
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.downloads.length, 1);
  assert.equal(app.calls.at(-1).args.p_search, "OS 123");
  assert.match(await app.csv(), /Busca: OS 123/);
});

test("datas personalizadas vazias, inválidas ou invertidas bloqueiam exportação e preservam o resultado aplicado", async () => {
  const app = harness();
  await app.mount();
  await app.change(control("data-attendance-embedded-period", "custom"));
  await app.change(control("data-attendance-analysis-date", "2026-11-01", { attendanceAnalysisDate: "start" }));
  await app.change(control("data-attendance-analysis-date", "2026-11-30", { attendanceAnalysisDate: "end" }));
  const appliedHtml = app.root.innerHTML;
  const before = app.calls.length;
  await app.change(control("data-attendance-analysis-date", "", { attendanceAnalysisDate: "start" }));
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.calls.length, before);
  assert.equal(app.downloads.length, 0);
  assert.equal(app.root.innerHTML, appliedHtml);
  assert.match(app.notices.at(-1)[0], /datas inicial e final válidas/);

  await app.change(control("data-attendance-analysis-date", "2026-12-01", { attendanceAnalysisDate: "start" }));
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.calls.length, before);
  assert.match(app.notices.at(-1)[0], /data inicial não pode ser posterior/);
  await app.change(control("data-attendance-analysis-date", "2026-02-30", { attendanceAnalysisDate: "start" }));
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.calls.length, before);
  assert.match(app.notices.at(-1)[0], /datas inicial e final válidas/);

  await app.change(control("data-attendance-analysis-date", "2026-11-01", { attendanceAnalysisDate: "start" }));
  await app.click(control("data-attendance-analysis-export"));
  assert.equal(app.downloads.length, 1);
  assert.equal(app.calls.at(-1).args.p_start_date, "2026-11-01");
  assert.equal(app.calls.at(-1).args.p_end_date, "2026-11-30");
});
