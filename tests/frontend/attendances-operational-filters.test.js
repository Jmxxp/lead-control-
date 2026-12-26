"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/attendances.js"), "utf8");
const styles = readFileSync(require.resolve("../../assets/css/attendances.css"), "utf8");
const hooks = {};
const window = { __ATTENDANCES_TEST_HOOKS__: hooks };
vm.runInNewContext(source, { window }, { filename: "assets/js/attendances.js" });

const plain = (value) => JSON.parse(JSON.stringify(value));
const reference = new Date("2026-09-04T15:00:00Z");

test("listagem operacional inicia em Hoje sem contar o padrão como filtro extra", () => {
  assert.deepEqual(plain(hooks.createOperationalFilters()), {
    search: "",
    tag: "all",
    professional: "all",
    period: "today",
    specificDate: "",
    startDate: "",
    endDate: "",
    link: "all",
  });
  assert.deepEqual(plain(hooks.embeddedAttendanceRange(hooks.createOperationalFilters(), reference)), {
    startDate: "2026-09-04",
    endDate: "2026-09-04",
    label: "Hoje",
  });
  assert.deepEqual(
    plain(hooks.embeddedAttendanceRange({}, reference)),
    plain(hooks.embeddedAttendanceRange(undefined, reference)),
  );
  assert.equal(hooks.embeddedAttendanceRange({}, reference).label, "Hoje");
});

test("atalhos de semana, mês e ano enviam limites exatos ao RPC", () => {
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({ period: "currentWeek" }, reference)), {
    startDate: "2026-08-31",
    endDate: "2026-09-04",
    label: "Esta semana",
  });
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({ period: "currentMonth" }, reference)), {
    startDate: "2026-09-01",
    endDate: "2026-09-04",
    label: "Mês atual",
  });
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({ period: "currentYear" }, reference)), {
    startDate: "2026-01-01",
    endDate: "2026-09-04",
    label: "Ano atual",
  });
});

test("data específica, intervalo e todo o período produzem recortes sem ambiguidade", () => {
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({
    period: "specificDate",
    specificDate: "2026-07-18",
  }, reference)), {
    startDate: "2026-07-18",
    endDate: "2026-07-18",
    label: "18/07/2026",
  });
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({
    period: "custom",
    startDate: "2026-06-10",
    endDate: "2026-07-18",
  }, reference)), {
    startDate: "2026-06-10",
    endDate: "2026-07-18",
    label: "10/06/2026 a 18/07/2026",
  });
  assert.deepEqual(plain(hooks.embeddedAttendanceRange({ period: "all" }, reference)), {
    startDate: null,
    endDate: null,
    label: "Todo o período",
  });
});

test("controles de data aparecem apenas no recorte correspondente e mantêm layout responsivo", () => {
  assert.match(source, /<option value="currentYear"[^>]*>Este ano<\/option>/);
  assert.match(source, /<option value="specificDate"[^>]*>Data específica<\/option>/);
  assert.match(source, /<option value="custom"[^>]*>Período personalizado<\/option>/);
  assert.match(source, /data-attendance-filter-date="specific"/);
  assert.match(source, /data-attendance-filter-date="start"/);
  assert.match(source, /data-attendance-filter-date="end"/);
  assert.match(source, /queueMicrotask\(\(\) => \{[\s\S]*?focusSelector[\s\S]*?data-attendance-filter-date="specific"[\s\S]*?\.focus\(\)/);
  assert.match(styles, /\.attendance-operational-filter-panel\s*\{[\s\S]*?grid-template-columns:\s*repeat\(4,/);
  assert.match(styles, /\.attendance-operational-date-input:not\(\.is-visible\)\s*\{[\s\S]*?display:\s*none;/);
});

test("profissional arquivado continua pesquisável pelo mesmo cadastro fora da página recente", () => {
  const archivedId = "11111111-1111-4111-8111-111111111111";
  const workspace = hooks.normalizeWorkspace({
    professionals: [{ id: "22222222-2222-4222-8222-222222222222", name: "Ana Atual" }],
    historical_professionals: [{ id: archivedId, name: "Maria Arquivada" }],
    attendances: [],
  });

  assert.deepEqual(plain(hooks.professionalOptions(workspace.professionals, workspace.records)), ["Ana Atual", "Maria Arquivada"]);
  assert.deepEqual(plain(hooks.registeredProfessionalRecords(workspace.professionals).map(({ name }) => name)), ["Ana Atual"]);
  assert.equal(hooks.attendanceProfessionalId("Maria Arquivada", workspace.professionals), archivedId);

  const legacyOptions = hooks.professionalOptions(workspace.professionals, [
    { professionalName: "MARIA ARQUIVADA" }, { professionalName: "Antigo Sobrenome" },
  ]);
  assert.deepEqual(plain(legacyOptions), ["Ana Atual", "Antigo Sobrenome", "Maria Arquivada"]);
  assert.equal(hooks.attendanceProfessionalId("Antigo Sobrenome", workspace.professionals), null);

  const args = hooks.embeddedAnalysisRequestArgs({
    storeId: "loja",
    availableProfessionals: workspace.professionals,
    filters: { ...hooks.createOperationalFilters(), professional: "Maria Arquivada" },
  });
  assert.equal(args.p_professional_id, archivedId);
  assert.equal(args.p_professional_name, null);
});
