"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../../assets/js/attendances.js"), "utf8");
const hooks = {};
const window = { __ATTENDANCES_TEST_HOOKS__: hooks };
// Exercise the actual renderer without exposing mutable state in production.
const instrumentedSource = source.replace(
  "Object.assign(global.__ATTENDANCES_TEST_HOOKS__, {",
  `Object.assign(global.__ATTENDANCES_TEST_HOOKS__, {
    usesServerMorningAuditGoals: morningUsesServerTeamGoals,
    renderMorningAuditCard(morning, key) {
      const previous = state.morning;
      state.morning = morning;
      try { return renderMorningGoalCard(key, "Meta", "fa-calendar-day", "dia"); }
      finally { state.morning = previous; }
    },`,
);
assert.notEqual(instrumentedSource, source, "o teste deve instrumentar o renderer real");
vm.runInNewContext(instrumentedSource, { window }, { filename: "assets/js/attendances.js" });

function workspace(overrides = {}) {
  return hooks.normalizeMorningWorkspace({
    licensed: true, configured: true,
    today: "2026-09-16", week_start: "2026-09-14", week_end: "2026-09-20",
    monthly_goal: 26000,
    goals: {
      today: { target: 1000, actual: 300 },
      week: { target: 5000, actual: 1500 },
      month: { target: 26000, actual: 6000 },
    },
    professionals: [
      { id: "seller-a", name: "Ana", good_morning_seller_enabled: true, goal_amount: 13000, actual_month: 5000, actual_week: 1500, actual_today: 300 },
      { id: "seller-b", name: "Bia", good_morning_seller_enabled: true, goal_amount: 13000, actual_month: 1000, actual_week: 0, actual_today: 0 },
    ],
    ...overrides,
  });
}

function septemberStartWorkspace(closedDays = [], participantCount = 1, overrides = {}) {
  return workspace({
    today: "2026-09-01", week_start: "2026-09-01", week_end: "2026-09-06",
    closed_days: closedDays,
    goals: {
      today: { target: 0, actual: 0 },
      week: { target: 0, actual: 0 },
      month: { target: 26000, actual: 0 },
    },
    professionals: Array.from({ length: participantCount }, (_, index) => ({
      id: `seller-${index}`, name: `Vendedor ${index}`,
      goal_amount: 26000 / participantCount,
      actual_month: 0, actual_week: 0, actual_today: 0,
    })),
    ...overrides,
  });
}

function context(morning) {
  return hooks.calculateMorningWorkingDayContext(morning.today, morning.weekStart, morning.weekEnd, morning.closedDays);
}

function sum(values) {
  return [...values].reduce((total, value) => total + value, 0);
}

function cardText(morning, key = "today") {
  return hooks.renderMorningAuditCard(morning, key)
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

test("domingo não entra nos divisores e a diária nasce diretamente do saldo mensal", () => {
  const scenarios = [
    { today: "2026-11-09", weekStart: "2026-11-09", weekEnd: "2026-11-15", remaining: 6, monthRemaining: 19, weekCents: 789474, working: true },
    { today: "2026-11-13", weekStart: "2026-11-09", weekEnd: "2026-11-15", remaining: 2, monthRemaining: 15, weekCents: 333333, working: true },
    { today: "2026-11-14", weekStart: "2026-11-09", weekEnd: "2026-11-15", remaining: 1, monthRemaining: 14, weekCents: 178571, working: true },
    { today: "2026-11-15", weekStart: "2026-11-09", weekEnd: "2026-11-15", remaining: 0, monthRemaining: 13, weekCents: 0, working: false },
    { today: "2026-11-16", weekStart: "2026-11-16", weekEnd: "2026-11-22", remaining: 6, monthRemaining: 13, weekCents: 1153846, working: true },
  ];
  for (const scenario of scenarios) {
    const morning = workspace({
      today: scenario.today, week_start: scenario.weekStart, week_end: scenario.weekEnd,
      monthly_goal: 25000,
      goals: { month: { target: 25000, actual: 0 }, week: { actual: 0 }, today: { actual: 0 } },
      professionals: [{ id: "seller-a", name: "Ana", goal_amount: 25000, actual_month: 0, actual_week: 0, actual_today: 0 }],
    });
    const days = context(morning);
    assert.equal(days.total, 25, scenario.today);
    assert.equal(days.weekWorkdays, 6, scenario.today);
    assert.equal(days.weekAllocationWorkdays, 6, scenario.today);
    assert.equal(days.remainingWeekWorkdays, scenario.remaining, scenario.today);
    assert.equal(days.remainingWorkdays, scenario.monthRemaining, scenario.today);
    assert.equal(days.todayIsWorkingDay, scenario.working, scenario.today);
    const plan = hooks.calculateMorningRemainingGoalPlan(morning, days);
    assert.equal(plan.weekTargetCents, scenario.weekCents);
    if (!scenario.working) {
      assert.equal(plan.todayTargetCents, 0);
      assert.match(cardText(morning), /Sem expediente hoje/);
    } else {
      assert.equal(plan.todayTargetCents, Math.round(2500000 / scenario.monthRemaining));
    }
  }
});

test("domingos nas bordas do mês não viram dias úteis nem na contagem mensal nem na semana parcial", () => {
  for (const scenario of [
    { today: "2026-11-01", total: 25, week: 0, remaining: 0, working: false },
    { today: "2026-11-30", total: 25, week: 1, remaining: 1, working: true },
    { today: "2026-05-31", total: 26, week: 6, remaining: 0, working: false },
  ]) {
    const days = hooks.calculateMorningWorkingDayContext(scenario.today);
    assert.equal(days.total, scenario.total, scenario.today);
    assert.equal(days.weekWorkdays, scenario.week, scenario.today);
    assert.equal(days.weekAllocationWorkdays, scenario.week, scenario.today);
    assert.equal(days.remainingWeekWorkdays, scenario.remaining, scenario.today);
    assert.equal(days.todayIsWorkingDay, scenario.working, scenario.today);
  }
});

function functionSource(name) {
  const start = source.search(new RegExp(`^  (?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `a função real ${name} deve existir`);
  const remaining = source.slice(start);
  const next = remaining.slice(1).search(/^  (?:async )?function \w+\(/m);
  return next < 0 ? remaining : remaining.slice(0, next + 1);
}

function configurationHarness(monthlyGoal, amounts, options = {}) {
  const calls = [];
  const submit = { disabled: false };
  const status = { textContent: "", classList: { toggle() {} } };
  const form = {
    querySelector(selector) {
      if (selector === 'button[type="submit"]') return submit;
      if (selector === "[data-morning-allocation-status]") return status;
      return null;
    },
  };
  const context = {
    state: {
      active: true, selectedStoreId: "store", contextGeneration: 1,
      morningConfigOpen: true, morning: { closedDaysConfigurationAvailable: false, ...options.morning },
      morningDraft: { monthlyGoal, mode: "custom", closedDays: options.closedDays || [], professionals: amounts.map((goalAmount, index) => ({ id: `seller-${index}`, name: `Vendedor ${index}`, goalAmount })) },
      root: { querySelector: () => form },
    },
    canManageMorningSettings: () => true,
    canOpenMorningConfig: () => true,
    captureMorningDraftInputs() {},
    renderMorningClosedDaysConfig: () => "",
    renderMorningSellerConfigRow: () => "",
    escapeHtml: String,
    formatCurrency: (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value),
    notify() {}, refreshMorningRegion() {}, invalidateMorningRequests() {},
    commitPendingMorningClosedDay: () => ({ valid: true }),
    normalizeMorningClosedDays: hooks.normalizeMorningClosedDays,
    normalizeMorningWorkspace: hooks.normalizeMorningWorkspace,
    rpc: async (name, args) => { calls.push({ name, args }); return options.response || {}; },
    flushDeferredMorningRealtime: () => true,
  };
  vm.createContext(context);
  vm.runInContext([
    "normalizeMoney", "morningMoneyCents", "morningParticipants", "morningDraftTotal",
    "renderMorningConfig", "syncMorningConfigPreview", "saveMorningSettings",
  ].map(functionSource).join("\n"), context);
  return { context, calls, submit, status };
}

test("card diário explica o corte e compara a meta ao mesmo realizado usado no saldo", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    configuration_actual_snapshot_active: true,
    actual_today_before_configuration: 300,
    goals: {
      today: { target: 1000, actual: 450 },
      week: { target: 5000, actual: 1650 },
      month: { target: 26000, actual: 6150 },
    },
  });
  const performance = hooks.calculateMorningGoalPerformance(morning, "today");
  assert.equal(performance.actualCents, 15000);
  assert.equal(performance.remainingCents, 85000);
  const text = cardText(morning);
  assert.match(text, /15%/);
  assert.match(text, /R\$ 150,00 realizado/);
  assert.match(text, /Faltam R\$ 850,00/);
  assert.match(text, /R\$ 450,00/);
  assert.match(text, /R\$ 300,00/);
  assert.match(text, /configura[çc][ãa]o/i);
});

test("sem corte, o card diário usa o realizado integral e preserva o excedente", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    goals: {
      today: { target: 1000, actual: 1200 },
      week: { target: 5000, actual: 2200 },
      month: { target: 26000, actual: 6700 },
    },
  });
  const text = cardText(morning);
  assert.match(text, /120%/);
  assert.match(text, /R\$ 1\.200,00 realizado/);
  assert.match(text, /R\$ 200,00 acima da meta/);
});

test("saldos assinados individuais fecham com o coletivo quando toda venda pertence aos participantes", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    goals: {
      today: { target: 1000, actual: 1200 },
      week: { target: 5000, actual: 2200 },
      month: { target: 26000, actual: 6700 },
    },
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 13000, actual_month: 1900, actual_week: 1400, actual_today: 900 },
      { id: "seller-b", name: "Bia", goal_amount: 13000, actual_month: 4800, actual_week: 800, actual_today: 300 },
    ],
  });
  const performance = hooks.calculateMorningGoalPerformance(morning, "today");
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.targetCents)), performance.targetCents);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.actualCents)), performance.actualCents);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.balanceCents)), performance.balanceCents);
  assert.equal(performance.surplusCents, 20000);
  assert.ok([...performance.professionals.values()].some((entry) => entry.surplusCents > 0));
  assert.ok([...performance.professionals.values()].some((entry) => entry.remainingCents > 0));
});

test("venda de não participante aparece no coletivo e explica a diferença da soma individual", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 13000, actual_month: 4000, actual_week: 900, actual_today: 100 },
      { id: "seller-b", name: "Bia", goal_amount: 13000, actual_month: 1500, actual_week: 500, actual_today: 100 },
      { id: "seller-c", name: "Sem meta", good_morning_seller_enabled: false, goal_amount: 0, actual_month: 500, actual_week: 100, actual_today: 100 },
    ],
  });
  const performance = hooks.calculateMorningGoalPerformance(morning, "today");
  assert.equal(performance.actualCents, 30000);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.actualCents)), 20000);
  assert.equal(performance.otherProfessionalActualCents, 10000);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.balanceCents)) + performance.otherProfessionalActualCents, performance.balanceCents);
  assert.equal(sum(hooks.calculateMorningIndividualRemaining(morning, "today").values()), 70000);
  const text = cardText(morning);
  assert.match(text, /Vendas de outros profissionais/);
  assert.match(text, /\+ R\$ 100,00/);
});

test("resposta parcial aplica novas vendas ao total anterior sem perder valores fora da equipe", () => {
  const before = workspace({
    goals: {
      today: { target: 1000, actual: 350 },
      week: { target: 5000, actual: 1600 },
      month: { target: 26000, actual: 6500 },
    },
  });
  const after = hooks.normalizeMorningWorkspace({
    licensed: true, configured: true,
    today: before.today, week_start: before.weekStart, week_end: before.weekEnd,
    monthly_goal: 26000,
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 13000, actual_month: 5400, actual_week: 1900, actual_today: 700 },
      { id: "seller-b", name: "Bia", goal_amount: 13000 },
    ],
  }, before);
  assert.equal(after.professionals[1].actualMonth, 1000);
  assert.equal(after.goals.today.actual, 750);
  assert.equal(after.goals.week.actual, 2000);
  assert.equal(after.goals.month.actual, 6900);
});

test("resposta parcial sem novos realizados preserva o total e zero explícito é autoritativo", () => {
  const before = workspace();
  const partial = {
    licensed: true, configured: true,
    today: before.today, week_start: before.weekStart, week_end: before.weekEnd,
    monthly_goal: 26000,
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 13000 },
      { id: "seller-b", name: "Bia", goal_amount: 13000 },
    ],
  };
  assert.equal(hooks.normalizeMorningWorkspace(partial, before).goals.month.actual, 6000);
  const explicitZero = hooks.normalizeMorningWorkspace({
    ...partial,
    goals: { today: { actual: 0 }, week: { actual: 0 }, month: { actual: 0 } },
  }, before);
  assert.equal(explicitZero.goals.today.actual, 0);
  assert.equal(explicitZero.goals.week.actual, 0);
  assert.equal(explicitZero.goals.month.actual, 0);
});

test("feriado retroativo anterior a hoje preserva a cota semanal sem cobrar novamente dias passados", () => {
  const regular = workspace();
  const regularPlan = hooks.calculateMorningRemainingGoalPlan(regular, context(regular));
  assert.equal(regularPlan.weekTargetCents, 744615);
  assert.equal(regularPlan.todayTargetCents, 156154);

  const retroactive = workspace({ closed_days: [{ date: "2026-09-15", reason: "Feriado retroativo" }] });
  const retroactiveContext = context(retroactive);
  const retroactivePlan = hooks.calculateMorningRemainingGoalPlan(retroactive, retroactiveContext);
  assert.equal(retroactiveContext.total, 25);
  assert.equal(retroactiveContext.weekWorkdays, 5);
  assert.equal(retroactiveContext.remainingWeekWorkdays, 4);
  assert.equal(retroactiveContext.weekAllocationWorkdays, 6);
  assert.equal(retroactivePlan.weekTargetCents, 744615);
  assert.equal(retroactivePlan.todayTargetCents, 156154);
  assert.equal(sum(retroactivePlan.todayTargetsCents.values()), 156154);
  assert.equal(sum(retroactivePlan.weekTargetsCents.values()), 744615);
  assert.equal(retroactive.goals.today.actual, 300);
  assert.equal(retroactive.goals.week.actual, 1500);
  assert.equal(retroactive.goals.month.actual, 6000);

  retroactive.closedDays = [];
  const reopenedPlan = hooks.calculateMorningRemainingGoalPlan(retroactive, context(retroactive));
  assert.equal(reopenedPlan.weekTargetCents, regularPlan.weekTargetCents);
  assert.equal(reopenedPlan.todayTargetCents, regularPlan.todayTargetCents);
});

test("feriado anterior à semana não conta dias passados novamente no saldo futuro", () => {
  const regular = workspace();
  const retroactive = workspace({ closed_days: [{ date: "2026-09-07", reason: "Feriado anterior" }] });
  const regularContext = context(regular);
  const retroactiveContext = context(retroactive);
  assert.equal(retroactiveContext.total, regularContext.total - 1);
  assert.equal(retroactiveContext.remainingMonthWorkdaysFromWeekStart, regularContext.remainingMonthWorkdaysFromWeekStart);
  const regularPlan = hooks.calculateMorningRemainingGoalPlan(regular, regularContext);
  const retroactivePlan = hooks.calculateMorningRemainingGoalPlan(retroactive, retroactiveContext);
  assert.equal(retroactivePlan.weekTargetCents, regularPlan.weekTargetCents);
  assert.equal(retroactivePlan.todayTargetCents, regularPlan.todayTargetCents);
});

test("feriados futuros aumentam a diária pelo saldo mensal e o coletivo independe do número de vendedores", () => {
  const cases = [
    { dates: [], openDays: 5, monthOpenDays: 26, dailyCents: 100000, weekCents: 500000 },
    { dates: ["2026-09-02"], openDays: 4, monthOpenDays: 25, dailyCents: 104000, weekCents: 416000 },
    { dates: ["2026-09-02", "2026-09-05"], openDays: 3, monthOpenDays: 24, dailyCents: 108333, weekCents: 325000 },
  ];
  for (const participantCount of [1, 2, 4]) {
    for (const scenario of cases) {
      const morning = septemberStartWorkspace(scenario.dates.map((date) => ({ date, reason: "Feriado" })), participantCount);
      const workingDays = context(morning);
      const plan = hooks.calculateMorningRemainingGoalPlan(morning, workingDays);
      assert.equal(workingDays.remainingWeekWorkdays, scenario.openDays);
      assert.equal(workingDays.remainingWorkdays, scenario.monthOpenDays);
      assert.equal(workingDays.weekAllocationWorkdays, 5);
      assert.equal(workingDays.remainingMonthAllocationWorkdaysFromWeekStart, 26);
      assert.equal(plan.weekTargetCents, scenario.weekCents);
      assert.equal(plan.todayTargetCents, scenario.dailyCents);
      assert.equal(sum(plan.weekTargetsCents.values()), scenario.weekCents);
      assert.equal(sum(plan.todayTargetsCents.values()), scenario.dailyCents);
      const targets = [...plan.todayTargetsCents.values()];
      assert.ok(Math.max(...targets) - Math.min(...targets) <= 1);
    }
  }
});

test("dia de hoje fechado zera a diária e o próximo aberto usa o saldo mensal pelos dias restantes", () => {
  const morning = septemberStartWorkspace([{ date: "2026-09-01", reason: "Feriado" }]);
  const closedDayPlan = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(closedDayPlan.weekTargetCents, 416000);
  assert.equal(closedDayPlan.todayTargetCents, 0);
  morning.today = "2026-09-02";
  const nextOpenDayPlan = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(nextOpenDayPlan.weekTargetCents, 416000);
  assert.equal(nextOpenDayPlan.todayTargetCents, 104000);
});

test("feriado futuro em outra semana também aumenta a diária pelo divisor mensal", () => {
  const regular = septemberStartWorkspace();
  const closedFutureWeek = septemberStartWorkspace([{ date: "2026-09-21", reason: "Feriado futuro" }]);
  const regularPlan = hooks.calculateMorningRemainingGoalPlan(regular, context(regular));
  const holidayContext = context(closedFutureWeek);
  const holidayPlan = hooks.calculateMorningRemainingGoalPlan(closedFutureWeek, holidayContext);
  assert.equal(holidayContext.remainingWeekWorkdays, 5);
  assert.equal(holidayContext.remainingWorkdays, 25);
  assert.equal(regularPlan.todayTargetCents, 100000);
  assert.equal(holidayPlan.todayTargetCents, 104000);
  assert.equal(holidayPlan.weekTargetCents, 520000);
});

test("semana inteiramente fechada recebe cota zero e redistribui seu peso para semanas abertas", () => {
  const currentWeekClosed = septemberStartWorkspace([1, 2, 3, 4, 5].map((day) => ({
    date: `2026-09-0${day}`, reason: "Semana sem expediente",
  })));
  const closedContext = context(currentWeekClosed);
  const closedPlan = hooks.calculateMorningRemainingGoalPlan(currentWeekClosed, closedContext);
  assert.equal(closedContext.weekAllocationWorkdays, 0);
  assert.equal(closedContext.remainingMonthAllocationWorkdaysFromWeekStart, 21);
  assert.equal(closedPlan.weekTargetCents, 0);
  assert.equal(closedPlan.todayTargetCents, 0);

  const futureWeekClosed = septemberStartWorkspace([7, 8, 9, 10, 11, 12].map((day) => ({
    date: `2026-09-${String(day).padStart(2, "0")}`, reason: "Semana sem expediente",
  })));
  const openContext = context(futureWeekClosed);
  const openPlan = hooks.calculateMorningRemainingGoalPlan(futureWeekClosed, openContext);
  assert.equal(openContext.weekAllocationWorkdays, 5);
  assert.equal(openContext.remainingMonthAllocationWorkdaysFromWeekStart, 20);
  assert.equal(openPlan.weekTargetCents, 650000);
  assert.equal(openPlan.todayTargetCents, 130000);
});

test("última semana aberta absorve todo saldo quando 30 de novembro está fechado", () => {
  const morning = workspace({
    today: "2026-11-28", week_start: "2026-11-23", week_end: "2026-11-29",
    monthly_goal: 100000,
    closed_days: [{ date: "2026-11-30", reason: "Sem expediente" }],
    goals: {
      today: { target: 0, actual: 0 },
      week: { target: 0, actual: 20000 },
      month: { target: 100000, actual: 90000 },
    },
    professionals: [{ id: "seller-a", name: "Ana", goal_amount: 100000, actual_month: 90000, actual_week: 20000, actual_today: 0 }],
  });
  const workingDays = context(morning);
  const plan = hooks.calculateMorningRemainingGoalPlan(morning, workingDays);
  assert.equal(workingDays.remainingWorkdays, 1);
  assert.equal(workingDays.weekAllocationWorkdays, 6);
  assert.equal(workingDays.remainingMonthAllocationWorkdaysFromWeekStart, 6);
  assert.equal(plan.weekTargetCents, 3000000);
  assert.equal(plan.todayTargetCents, 1000000);
  assert.equal(sum(plan.todayTargetsCents.values()), 1000000);
});

test("somente a estratégia de saldo mensal v3 libera metas autoritativas, inclusive sem feriados", () => {
  const storedGoals = {
    today: { target: 1000, actual: 0 },
    week: { target: 4000, actual: 0 },
    month: { target: 26000, actual: 0 },
  };
  const legacy = septemberStartWorkspace([{ date: "2026-09-02", reason: "Feriado" }], 2, {
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1", goals: storedGoals,
  });
  assert.equal(hooks.usesServerMorningAuditGoals(legacy), false);
  assert.equal(hooks.calculateMorningGoalPerformance(legacy, "today").targetCents, 104000);
  assert.equal(hooks.calculateMorningGoalPerformance(legacy, "week").targetCents, 416000);
  assert.match(cardText(legacy), /R\$ 1\.040,00/);

  const previousNominal = septemberStartWorkspace([{ date: "2026-09-02", reason: "Feriado" }], 2, {
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    weekly_goal_strategy: "remaining_month_nominal_week_quotas_v2",
    goals: { ...storedGoals, today: { target: 1250, actual: 0 }, week: { target: 5000, actual: 0 } },
  });
  assert.equal(hooks.usesServerMorningAuditGoals(previousNominal), false);
  assert.equal(hooks.calculateMorningGoalPerformance(previousNominal, "today").targetCents, 104000);
  assert.equal(hooks.calculateMorningGoalPerformance(previousNominal, "week").targetCents, 416000);
  const current = septemberStartWorkspace([{ date: "2026-09-02", reason: "Feriado" }], 2, {
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    goals: { ...storedGoals, today: { target: 1040, actual: 0 }, week: { target: 4160, actual: 0 } },
  });
  assert.equal(current.goalRebalanceStrategy, "remaining_month_opening_balance_v3");
  assert.equal(hooks.usesServerMorningAuditGoals(current), true);
  assert.equal(hooks.calculateMorningGoalPerformance(current, "today").targetCents, 104000);
  const noHoliday = septemberStartWorkspace([], 1, {
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1", goals: storedGoals,
  });
  assert.equal(hooks.usesServerMorningAuditGoals(noHoliday), false);
  assert.equal(hooks.calculateMorningGoalPerformance(noHoliday, "week").targetCents, 500000);
});

test("salvar calendário envia feriado e metas atomicamente e atualiza a diária com a resposta recebida", async () => {
  const closedDays = [{ date: "2026-09-02", reason: "Feriado municipal" }];
  const { context: saveContext, calls } = configurationHarness(26000, [13000, 13000], {
    closedDays,
    morning: { today: "2026-09-01", closedDaysConfigurationAvailable: true },
    response: {
      licensed: true, configured: true,
      today: "2026-09-01", week_start: "2026-09-01", week_end: "2026-09-06",
      monthly_goal: 26000, closed_days: closedDays,
      closed_days_configuration_available: true,
      goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
      weekly_goal_strategy: "remaining_month_nominal_week_quotas_v2",
      goal_rebalance_strategy: "remaining_month_opening_balance_v3",
      goals: {
        today: { target: 1040, actual: 0 },
        week: { target: 4160, actual: 0 },
        month: { target: 26000, actual: 0 },
      },
      professionals: [
        { id: "seller-0", name: "Ana", goal_amount: 13000, actual_month: 0, actual_week: 0, actual_today: 0 },
        { id: "seller-1", name: "Bia", goal_amount: 13000, actual_month: 0, actual_week: 0, actual_today: 0 },
      ],
    },
  });
  await saveContext.saveMorningSettings();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "morningSave");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args.p_closed_days)), closedDays);
  assert.equal(calls[0].args.p_monthly_goal, 26000);
  assert.equal(calls[0].args.p_allocations.length, 2);
  assert.equal(saveContext.state.morningConfigOpen, false);
  assert.equal(saveContext.state.morningDraft, null);
  assert.equal(saveContext.state.morning.closedDays[0].date, "2026-09-02");
  assert.equal(hooks.calculateMorningGoalPerformance(saveContext.state.morning, "today").targetCents, 104000);
  assert.equal(hooks.calculateMorningGoalPerformance(saveContext.state.morning, "week").targetCents, 416000);
  assert.equal(sum(hooks.calculateMorningIndividualRemaining(saveContext.state.morning, "today").values()), 104000);
});

test("salvar feriado retroativo com um futuro recalcula os dias restantes e mantém todas as vendas", async () => {
  const closedDays = [
    { date: "2026-09-02", reason: "Feriado cadastrado depois" },
    { date: "2026-09-05", reason: "Sem expediente" },
  ];
  const { context: saveContext, calls } = configurationHarness(26000, [13000, 13000], {
    closedDays,
    morning: { today: "2026-09-03", closedDaysConfigurationAvailable: true },
    response: {
      licensed: true, configured: true,
      today: "2026-09-03", week_start: "2026-09-01", week_end: "2026-09-06",
      monthly_goal: 26000, closed_days: closedDays,
      closed_days_configuration_available: true,
      goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
      weekly_goal_strategy: "remaining_month_nominal_week_quotas_v2",
      goal_rebalance_strategy: "remaining_month_opening_balance_v3",
      goals: {
        today: { target: 1108.70, actual: 200 },
        week: { target: 2717.39, actual: 700 },
        month: { target: 26000, actual: 700 },
      },
      professionals: [
        { id: "seller-0", name: "Ana", goal_amount: 13000, actual_month: 700, actual_week: 700, actual_today: 200 },
        { id: "seller-1", name: "Bia", goal_amount: 13000, actual_month: 0, actual_week: 0, actual_today: 0 },
      ],
    },
  });
  await saveContext.saveMorningSettings();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "morningSave");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args.p_closed_days)), closedDays);
  const morning = saveContext.state.morning;
  const workingDays = context(morning);
  const plan = hooks.calculateMorningRemainingGoalPlan(morning, workingDays);
  assert.equal(workingDays.remainingWeekWorkdays, 2);
  assert.equal(workingDays.remainingWorkdays, 23);
  assert.equal(plan.weekTargetCents, 271739);
  assert.equal(plan.todayTargetCents, 110870);
  assert.equal(morning.goals.today.actual, 200);
  assert.equal(morning.goals.week.actual, 700);
  assert.equal(morning.goals.month.actual, 700);
  assert.equal(sum(hooks.calculateMorningIndividualRemaining(morning, "today").values()), 90870);
});

test("mês inteiro fechado preserva saldo mensal sem cotas semanais ou divisão por zero", () => {
  const closedDays = [];
  for (let day = 1; day <= 30; day += 1) {
    if (new Date(Date.UTC(2026, 8, day)).getUTCDay() === 0) continue;
    closedDays.push({ date: `2026-09-${String(day).padStart(2, "0")}`, reason: "Mês sem expediente" });
  }
  const morning = septemberStartWorkspace(closedDays, 4);
  const workingDays = context(morning);
  const plan = hooks.calculateMorningRemainingGoalPlan(morning, workingDays);
  assert.equal(workingDays.total, 0);
  assert.equal(workingDays.weekAllocationWorkdays, 0);
  assert.equal(workingDays.remainingMonthAllocationWorkdaysFromWeekStart, 0);
  assert.equal(plan.weekTargetCents, 0);
  assert.equal(plan.todayTargetCents, 0);
  assert.equal(sum(plan.weekTargetsCents.values()), 0);
  assert.equal(sum(plan.todayTargetsCents.values()), 0);
  assert.equal(morning.goals.month.target, 26000);
  assert.equal(sum(hooks.calculateMorningIndividualRemaining(morning, "month").values()), 2600000);
});

test("diferença de um centavo bloqueia configuração, preview e RPC de salvamento", async () => {
  const { context, calls, submit, status } = configurationHarness(50, [49.99]);
  const html = context.renderMorningConfig().replace(/\s+/g, " ");
  assert.match(html, /Faltam R\$ 0,01/);
  assert.match(html, /type="submit" disabled/);
  context.syncMorningConfigPreview();
  assert.equal(submit.disabled, true);
  assert.match(status.textContent.replace(/\s+/g, " "), /Faltam R\$ 0,01/);
  await context.saveMorningSettings();
  assert.equal(calls.length, 0);
  assert.match(context.state.morningError, /soma das metas individuais/i);
});

test("soma de dez e vinte centavos fecha exatamente e envia distribuição válida", async () => {
  const { context, calls, submit } = configurationHarness(0.30, [0.10, 0.20]);
  assert.equal(context.morningDraftTotal(), 0.30);
  const html = context.renderMorningConfig();
  assert.match(html, /Distribuição completa/);
  assert.doesNotMatch(html, /type="submit" disabled/);
  context.syncMorningConfigPreview();
  assert.equal(submit.disabled, false);
  await context.saveMorningSettings();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.p_monthly_goal, 0.30);
  assert.equal(calls[0].args.p_allocations[0].goal_amount, "0.10");
  assert.equal(calls[0].args.p_allocations[1].goal_amount, "0.20");
});

test("reconciliação negativa após reatribuição explica a soma sem duplicar venda da equipe", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    configuration_actual_snapshot_active: true,
    actual_today_before_configuration: 300,
    goals: {
      today: { target: 1000, actual: 300 },
      week: { target: 5000, actual: 1500 },
      month: { target: 26000, actual: 6000 },
    },
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 13000, actual_month: 4700, actual_week: 1200, actual_today: 0, actual_today_before_configuration: 300 },
      { id: "seller-b", name: "Bia", goal_amount: 13000, actual_month: 1300, actual_week: 300, actual_today: 300, actual_today_before_configuration: 0 },
    ],
  });
  const performance = hooks.calculateMorningGoalPerformance(morning, "today");
  assert.equal(performance.actualCents, 0);
  assert.equal(performance.otherProfessionalActualCents, -30000);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.balanceCents)) + performance.otherProfessionalActualCents, performance.balanceCents);
  const text = cardText(morning);
  assert.match(text, /Ajuste de conciliação do realizado/);
  assert.match(text, /− R\$ 300,00/);
});

test("metas individuais semanais legadas divergentes são reconciliadas com a meta coletiva", () => {
  const morning = workspace({
    goal_strategy: "hierarchical_weekly_daily_team_balance_v1",
    goal_rebalance_strategy: "remaining_month_opening_balance_v3",
    goals: {
      today: { target: 1000, actual: 300 },
      week: { target: 2500, actual: 1500 },
      month: { target: 26000, actual: 6000 },
    },
    professionals: [
      { id: "seller-a", name: "Ana", goal_month_target: 13000, goal_week_target: 1200, goal_today_target: 500, actual_month: 5000, actual_week: 1500, actual_today: 300 },
      { id: "seller-b", name: "Bia", goal_month_target: 13000, goal_week_target: 1800, goal_today_target: 500, actual_month: 1000, actual_week: 0, actual_today: 0 },
    ],
  });
  const performance = hooks.calculateMorningGoalPerformance(morning, "week");
  assert.equal(performance.targetCents, 250000);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.targetCents)), 250000);
  assert.equal(sum([...performance.professionals.values()].map((entry) => entry.balanceCents)), performance.balanceCents);
});

test("saldo mensal de abertura forma a diária coletiva e a semana com um, dois ou quatro vendedores", () => {
  for (const participantCount of [1, 2, 4]) {
    const morning = workspace({
      today: "2026-11-13", week_start: "2026-11-09", week_end: "2026-11-15",
      monthly_goal: 100000,
      closed_days: [
        { date: "2026-11-02", reason: "Feriado" },
        { date: "2026-11-20", reason: "Feriado" },
      ],
      goals: {
        today: { target: 0, actual: 0 },
        week: { target: 0, actual: 22000 },
        month: { target: 100000, actual: 44000 },
      },
      professionals: Array.from({ length: participantCount }, (_, index) => ({
        id: `seller-${index}`, name: `Vendedor ${index}`,
        good_morning_seller_enabled: true,
        goal_amount: 100000 / participantCount,
        actual_month: 44000 / participantCount,
        actual_week: 22000 / participantCount,
        actual_today: 0,
      })),
    });
    const workingDays = context(morning);
    const plan = hooks.calculateMorningRemainingGoalPlan(morning, workingDays);

    assert.equal(workingDays.remainingWorkdays, 14);
    assert.equal(workingDays.remainingWeekWorkdays, 2);
    assert.equal(workingDays.weekAllocationWorkdays, 6);
    assert.equal(workingDays.remainingMonthAllocationWorkdaysFromWeekStart, 19);
    assert.equal(plan.weekTargetCents, 3000000, "22.000 já vendidos na semana + 56.000 × 2/14");
    assert.equal(plan.todayTargetCents, 400000, "(100.000 − 44.000 até ontem) ÷ 14 dias abertos");
    assert.equal(sum(plan.todayTargetsCents.values()), 400000);
    assert.equal(sum(plan.weekTargetsCents.values()), 3000000);
    const targets = [...plan.todayTargetsCents.values()];
    assert.ok(Math.max(...targets) - Math.min(...targets) <= 1);

    // Weekly and daily allocations share the same monthly opening balance.
    const monthlyPaceCents = Math.round((100000 - 44000) * 100 / workingDays.remainingWorkdays);
    assert.equal(monthlyPaceCents, 400000);
    assert.equal(monthlyPaceCents, plan.todayTargetCents);
  }
});

test("saldo mensal até ontem mantém a diária fixa durante vendas de hoje e recalcula no próximo dia aberto", () => {
  const morning = workspace({
    today: "2026-11-13", week_start: "2026-11-09", week_end: "2026-11-15",
    monthly_goal: 120000,
    closed_days: [{ date: "2026-11-02", reason: "Feriado" }, { date: "2026-11-20", reason: "Feriado" }],
    goals: {
      today: { target: 0, actual: 2000 },
      week: { target: 0, actual: 30000 },
      month: { target: 120000, actual: 50000 },
    },
    professionals: [
      { id: "seller-a", name: "Ana", goal_amount: 60000, actual_month: 25000, actual_week: 15000, actual_today: 1000 },
      { id: "seller-b", name: "Bia", goal_amount: 60000, actual_month: 25000, actual_week: 15000, actual_today: 1000 },
    ],
  });
  const opening = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(context(morning).remainingWorkdays, 14);
  assert.equal(opening.todayTargetCents, 514286, "(120.000 − (50.000 − 2.000)) ÷ 14");
  assert.equal(opening.weekTargetCents, 3828571, "28.000 até ontem + 72.000 × 2/14");
  assert.equal(hooks.calculateMorningGoalPerformance(morning, "today").remainingCents, 314286);

  for (const key of ["today", "week", "month"]) morning.goals[key].actual += 3200;
  morning.professionals[0].actualToday += 3200;
  morning.professionals[0].actualWeek += 3200;
  morning.professionals[0].actualMonth += 3200;
  const afterSale = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(afterSale.todayTargetCents, opening.todayTargetCents);
  assert.equal(afterSale.weekTargetCents, opening.weekTargetCents);
  assert.deepEqual([...afterSale.todayTargetsCents], [...opening.todayTargetsCents]);
  assert.equal(hooks.calculateMorningGoalPerformance(morning, "today").surplusCents, 5714);

  morning.today = "2026-11-14";
  morning.goals.today.actual = 0;
  morning.professionals.forEach((professional) => { professional.actualToday = 0; });
  const tomorrow = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(context(morning).remainingWorkdays, 13);
  assert.equal(tomorrow.todayTargetCents, 513846, "saldo 66.800 dividido por 13 dias restantes");
  assert.equal(tomorrow.weekTargetCents, 3833846);
});

test("domingo preserva o realizado semanal como base e não cria excedente artificial", () => {
  for (const scenario of [
    { today: "2026-11-15", weekStart: "2026-11-09", weekEnd: "2026-11-15", monthActual: 15000, monthGoal: 25000, weekActual: 5000, remainingMonth: 13 },
    { today: "2026-05-31", weekStart: "2026-05-25", weekEnd: "2026-05-31", monthActual: 24000, monthGoal: 26000, weekActual: 6000, remainingMonth: 0 },
  ]) {
    const morning = workspace({
      today: scenario.today, week_start: scenario.weekStart, week_end: scenario.weekEnd,
      monthly_goal: scenario.monthGoal,
      goals: {
        today: { target: 0, actual: 0 },
        week: { target: 0, actual: scenario.weekActual },
        month: { target: scenario.monthGoal, actual: scenario.monthActual },
      },
      professionals: [{ id: "seller-a", name: "Ana", goal_amount: scenario.monthGoal, actual_month: scenario.monthActual, actual_week: scenario.weekActual, actual_today: 0 }],
    });
    const days = context(morning);
    const plan = hooks.calculateMorningRemainingGoalPlan(morning, days);
    assert.equal(days.remainingWeekWorkdays, 0);
    assert.equal(days.remainingWorkdays, scenario.remainingMonth);
    assert.equal(plan.todayTargetCents, 0);
    assert.equal(plan.weekTargetCents, scenario.weekActual * 100);
    assert.equal(hooks.calculateMorningGoalPerformance(morning, "week").balanceCents, 0);
    assert.equal(hooks.calculateMorningGoalPerformance(morning, "month").remainingCents, (scenario.monthGoal - scenario.monthActual) * 100);
  }
});

test("semana toda fechada zera suas metas mesmo havendo venda registrada em dia fechado", () => {
  const morning = septemberStartWorkspace([1, 2, 3, 4, 5].map((day) => ({ date: `2026-09-0${day}`, reason: "Sem expediente" })), 1, {
    goals: {
      today: { target: 0, actual: 50 },
      week: { target: 0, actual: 100 },
      month: { target: 26000, actual: 100 },
    },
  });
  const plan = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
  assert.equal(context(morning).weekWorkdays, 0);
  assert.equal(plan.weekTargetCents, 0);
  assert.equal(plan.todayTargetCents, 0);
  assert.equal(morning.goals.month.actual, 100);
});

test("diária arredonda diretamente o saldo mensal sem herdar um centavo do arredondamento semanal", () => {
  const morning = workspace({
    today: "2026-11-27", week_start: "2026-11-23", week_end: "2026-11-29",
    monthly_goal: 0.01,
    goals: { today: { actual: 0 }, week: { actual: 0 }, month: { target: 0.01, actual: 0 } },
    professionals: [{ id: "seller-a", name: "Ana", goal_amount: 0.01, actual_month: 0, actual_week: 0, actual_today: 0 }],
  });
  const days = context(morning);
  const plan = hooks.calculateMorningRemainingGoalPlan(morning, days);
  assert.equal(days.remainingWorkdays, 3);
  assert.equal(days.remainingWeekWorkdays, 2);
  assert.equal(plan.weekTargetCents, 1);
  assert.equal(Math.round(plan.weekTargetCents / days.remainingWeekWorkdays), 1);
  assert.equal(plan.todayTargetCents, 0, "um centavo dividido por três dias arredonda para zero hoje");
});

test("cumprir as diárias recalculadas encerra o mês exatamente, inclusive os centavos finais", () => {
  const scenarios = [
    { today: "2026-11-27", weekStart: "2026-11-23", weekEnd: "2026-11-29", expected: 33 },
    { today: "2026-11-28", weekStart: "2026-11-23", weekEnd: "2026-11-29", expected: 34 },
    { today: "2026-11-30", weekStart: "2026-11-30", weekEnd: "2026-11-30", expected: 33 },
  ];
  let soldMonthCents = 0;
  for (const scenario of scenarios) {
    const soldWeekCents = scenario.today === "2026-11-30" ? 0 : soldMonthCents;
    const morning = workspace({
      today: scenario.today, week_start: scenario.weekStart, week_end: scenario.weekEnd,
      monthly_goal: 1,
      goals: {
        today: { actual: 0 }, week: { actual: soldWeekCents / 100 },
        month: { target: 1, actual: soldMonthCents / 100 },
      },
      professionals: [{ id: "seller-a", name: "Ana", goal_amount: 1, actual_month: soldMonthCents / 100, actual_week: soldWeekCents / 100, actual_today: 0 }],
    });
    const plan = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
    assert.equal(plan.todayTargetCents, scenario.expected);
    assert.equal(sum(plan.todayTargetsCents.values()), scenario.expected);
    soldMonthCents += plan.todayTargetCents;
    morning.goals.month.actual = soldMonthCents / 100;
    morning.goals.week.actual = (soldWeekCents + plan.todayTargetCents) / 100;
    morning.goals.today.actual = plan.todayTargetCents / 100;
    morning.professionals[0].actualMonth = morning.goals.month.actual;
    morning.professionals[0].actualWeek = morning.goals.week.actual;
    morning.professionals[0].actualToday = morning.goals.today.actual;
    assert.equal(hooks.calculateMorningRemainingGoalPlan(morning, context(morning)).todayTargetCents, scenario.expected);
    assert.equal(hooks.calculateMorningGoalPerformance(morning, "today").remainingCents, 0);
    if (scenario.today === "2026-11-30") {
      assert.equal(hooks.calculateMorningGoalPerformance(morning, "month").remainingCents, 0);
    }
  }
  assert.equal(soldMonthCents, 100);
});

test("configuração pendente ou ausência de participantes não produz metas operacionais", () => {
  for (const morning of [
    septemberStartWorkspace([], 1, { configured: false }),
    septemberStartWorkspace([], 1, { professionals: [{ id: "seller-a", name: "Ana", good_morning_seller_enabled: false, goal_amount: 26000 }] }),
  ]) {
    const plan = hooks.calculateMorningRemainingGoalPlan(morning, context(morning));
    assert.equal(plan.todayTargetCents, 0);
    assert.equal(plan.weekTargetCents, 0);
    assert.equal(sum(plan.todayTargetsCents.values()), 0);
    assert.equal(sum(plan.weekTargetsCents.values()), 0);
  }
});
