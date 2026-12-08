"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/attendances.js"), "utf8");
const employeeId = "11111111-1111-4111-8111-111111111111";
const plain = (value) => JSON.parse(JSON.stringify(value));
const fixedInstant = "2026-12-08T12:00:00-03:00";
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [fixedInstant])); }
  static now() { return Date.parse(fixedInstant); }
}

class AnalysisRoot {
  constructor() {
    this.isConnected = true;
    this.innerHTML = "";
    this.handlers = {};
    this.classList = { add() {}, remove() {} };
  }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(name, callback) { this.handlers[name] = callback; }
  removeEventListener(name) { delete this.handlers[name]; }
  replaceChildren() { this.innerHTML = ""; }
  querySelector() { return null; }
  contains(element) { return Boolean(element); }
}

function control(attribute, value = "", dataset = {}) {
  return { value, dataset, closest(selectors) { return selectors.split(",").some((selector) => selector.trim() === `[${attribute}]`) ? this : null; } };
}

function harness() {
  const root = new AnalysisRoot();
  const calls = [];
  const hooks = {};
  const window = { __ATTENDANCES_TEST_HOOKS__: hooks, setTimeout, clearTimeout };
  vm.runInNewContext(source, { window, Element: AnalysisRoot, Date: FixedDate });
  const bridge = {
    profile: { role: "admin" },
    stores: [{ id: "store-a", name: "Ótica Centro", attendance_enabled: true }],
    notify() {},
    async rpc(name, args) {
      calls.push({ name, args: plain(args) });
      if (name === "lc_get_attendance_workspace") return { store_id: "store-a", professionals: [{ id: employeeId, name: "Ana" }] };
      const selected = args.p_professional_id === employeeId;
      const budget = args.p_tag === "budget";
      const metrics = selected
        ? budget ? { total: 1, budgets: 1, purchases: 0, other: 0, revenue: 0, ticket: 0, service_value: 60, average_service_value: 60 }
          : { total: 3, budgets: 1, purchases: 2, other: 0, revenue: 1000, ticket: 500, service_value: 90, average_service_value: 30 }
        : { total: 350, budgets: 300, purchases: 50, other: 0, revenue: 12500.5, ticket: 250.01, service_value: 1400.15, average_service_value: 4 };
      if (name === "lc_get_attendance_analysis_v1") {
        return { store_id: "store-a", metrics, professionals: [{ professional_id: employeeId, name: "Ana", ...metrics }] };
      }
      assert.equal(name, "lc_list_attendances_v4");
      const count = Math.min(args.p_limit, metrics.total);
      return {
        store_id: "store-a", total: metrics.total, has_more: count < metrics.total,
        items: Array.from({ length: count }, (_, index) => ({
          id: String(index), store_id: "store-a", professional_id: employeeId, professional_name: "Ana",
          customer_name: `Cliente ${index}`, attended_at: fixedInstant,
          tag: selected && !budget && index < 2 ? "purchase" : "budget",
          service_value: selected ? [10, 20, 60][index] : 1,
          purchase_value: selected && !budget ? [300, 700, 0][index] : 0,
        })),
      };
    },
  };
  return {
    root, calls, hooks,
    mount: () => window.AttendancesModule.renderEmbeddedAnalysis({ root, bridge, storeId: "store-a" }),
    click: (element) => root.handlers.click({ target: element }),
    change: (element) => root.handlers.change({ target: element }),
  };
}

function money(html, key) {
  const match = html.match(new RegExp(`data-attendance-financial="${key}"[^>]*>[\\s\\S]*?<strong>([^<]*)<\\/strong>`));
  assert.ok(match, `cartão financeiro ${key} deve estar presente`);
  return match[1].replace(/\s+/g, " ");
}

test("análise inicia no mês atual e seus totais financeiros não usam a página de 200 registros", async () => {
  const app = harness();
  await app.mount();
  const metricsCall = app.calls.find((call) => call.name === "lc_get_attendance_analysis_v1");
  const listCall = app.calls.find((call) => call.name === "lc_list_attendances_v4");
  assert.equal(metricsCall.args.p_start_date, "2026-12-01");
  assert.equal(metricsCall.args.p_end_date, "2026-12-08");
  assert.equal(listCall.args.p_limit, 200);
  assert.match(app.root.innerHTML, /value="currentMonth" selected/);
  assert.match(app.root.innerHTML, /Financeiro da equipe/);
  assert.equal(money(app.root.innerHTML, "revenue"), "R$ 12.500,50");
  assert.equal(money(app.root.innerHTML, "serviceValue"), "R$ 1.400,15");
  assert.equal(money(app.root.innerHTML, "averageServiceValue"), "R$ 4,00");
  assert.equal(money(app.root.innerHTML, "ticket"), "R$ 250,01");
  assert.ok(app.root.innerHTML.indexOf("data-attendance-analysis-finance") < app.root.innerHTML.indexOf("data-attendance-analysis-kpis"), "financeiro deve ficar junto do escopo e antes das contagens");
});

test("selecionar funcionário exibe seus quatro valores com o mesmo ID, período e parâmetros", async () => {
  const app = harness();
  await app.mount();
  await app.click(control("data-attendance-analysis-professional", "", { attendanceAnalysisProfessional: "Ana", attendanceAnalysisProfessionalId: employeeId }));
  assert.match(app.root.innerHTML, /Financeiro de Ana/);
  assert.equal(money(app.root.innerHTML, "revenue"), "R$ 1.000,00");
  assert.equal(money(app.root.innerHTML, "serviceValue"), "R$ 90,00");
  assert.equal(money(app.root.innerHTML, "averageServiceValue"), "R$ 30,00");
  assert.equal(money(app.root.innerHTML, "ticket"), "R$ 500,00");
  assert.match(app.root.innerHTML, /Valor dos atendimentos ÷ 3 atendimentos/);
  assert.match(app.root.innerHTML, /Faturamento ÷ 2 compras/);
  const [list, analysis] = app.calls.slice(-2);
  assert.equal(analysis.args.p_professional_id, employeeId);
  assert.deepEqual(Object.fromEntries(Object.entries(list.args).filter(([key]) => !["p_limit", "p_offset"].includes(key))), analysis.args);

  await app.change(control("data-attendance-embedded-period", "custom"));
  await app.change(control("data-attendance-analysis-date", "2026-11-01", { attendanceAnalysisDate: "start" }));
  await app.change(control("data-attendance-analysis-date", "2026-11-30", { attendanceAnalysisDate: "end" }));
  await app.change(control("data-attendance-analysis-filter", "budget", { attendanceAnalysisFilter: "tag" }));
  await app.change(control("data-attendance-analysis-filter", "lead", { attendanceAnalysisFilter: "link" }));
  assert.equal(money(app.root.innerHTML, "revenue"), "R$ 0,00");
  assert.equal(money(app.root.innerHTML, "ticket"), "R$ 0,00");
  assert.equal(money(app.root.innerHTML, "serviceValue"), "R$ 60,00");
  assert.equal(money(app.root.innerHTML, "averageServiceValue"), "R$ 60,00");
  assert.match(app.root.innerHTML, /Sem compras no período/);
  const scoped = app.calls.at(-1).args;
  assert.equal(scoped.p_professional_id, employeeId);
  assert.equal(scoped.p_start_date, "2026-11-01");
  assert.equal(scoped.p_end_date, "2026-11-30");
  assert.equal(scoped.p_tag, "budget");
  assert.equal(scoped.p_link_status, "lead");
  await app.click(control("data-attendance-embedded-refresh"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(app.calls.at(-1).args, scoped, "atualizar não deve devolver a análise para o mês padrão enquanto o usuário inspeciona um recorte");
});

test("limpar ou entrar novamente inicia mês atual, sem herdar o período da entrada anterior", async () => {
  const app = harness();
  await app.mount();
  await app.change(control("data-attendance-embedded-period", "previousMonth"));
  assert.equal(app.calls.at(-1).args.p_start_date, "2026-11-01");
  await app.click(control("data-attendance-analysis-clear"));
  assert.equal(app.calls.at(-1).args.p_start_date, "2026-12-01");
  assert.equal(app.calls.at(-1).args.p_end_date, "2026-12-08");
  await app.change(control("data-attendance-embedded-period", "previousMonth"));
  await app.mount();
  assert.equal(app.calls.at(-1).args.p_start_date, "2026-12-01");
  assert.equal(app.calls.at(-1).args.p_end_date, "2026-12-08");
});

test("financeiro local exclui cancelamentos, trata campos nulos e arredonda em centavos", () => {
  const { hooks } = harness();
  const records = [
    { tag: "purchase", service_value: 0.1, purchase_value: 0.1 },
    { tag: "purchase", service_value: 0.2, purchase_value: 0.2 },
    { tag: "budget", service_value: null, purchase_value: 4000 },
    { tag: "purchase", service_value: 999, purchase_value: 999, canceled_at: fixedInstant },
  ].map((row, index) => hooks.normalizeRecord({ id: String(index), store_id: "store-a", ...row }));
  const metrics = hooks.embeddedAttendanceMetricData(records);
  assert.equal(metrics.total, 3);
  assert.equal(metrics.purchases, 2);
  assert.equal(metrics.revenue, 0.3);
  assert.equal(metrics.serviceValue, 0.3);
  assert.equal(metrics.ticket, 0.15);
  assert.equal(metrics.averageServiceValue, 0.1);
});

test("campo financeiro ausente não vira zero nem total da amostra; médias derivam só dos agregados completos", () => {
  const { hooks } = harness();
  const partialRecords = Array.from({ length: 200 }, () => ({ tag: "purchase", purchaseValue: 500, serviceValue: 30 }));
  const missing = hooks.normalizeEmbeddedAnalysis({ metrics: { total: 350, purchases: 300 } }, partialRecords).metrics;
  const missingHtml = hooks.embeddedAttendanceFinanceMarkup(missing);
  assert.equal(money(missingHtml, "revenue"), "—");
  assert.equal(money(missingHtml, "serviceValue"), "—");
  assert.equal(money(missingHtml, "ticket"), "—");
  assert.equal(money(missingHtml, "averageServiceValue"), "—");
  const derived = hooks.normalizeEmbeddedAnalysis({ metrics: { total: 3, purchases: 2, revenue: 100.01, service_value: 10.01 } }, partialRecords).metrics;
  assert.equal(derived.ticket, 50.01);
  assert.equal(derived.averageServiceValue, 3.34);
  assert.deepEqual(plain(derived.financialAvailable), { revenue: true, serviceValue: true, ticket: true, averageServiceValue: true });
  const empty = hooks.normalizeEmbeddedAnalysis({ metrics: { total: 0, purchases: 0, revenue: 0, service_value: 0 } }).metrics;
  assert.equal(empty.ticket, 0);
  assert.equal(empty.averageServiceValue, 0);
  assert.equal(money(hooks.embeddedAttendanceFinanceMarkup(empty), "revenue"), "R$ 0,00");
});
