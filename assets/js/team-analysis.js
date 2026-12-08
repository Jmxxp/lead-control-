(() => {
  "use strict";

  const states = new WeakMap();
  const text = (value) => String(value ?? "");
  const escapeHtml = (value) => text(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character]));
  const normalize = (value) => text(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const currency = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value || 0);
  const dateLabel = (value) => new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(new Date(`${value}T12:00:00`));
  const dateInput = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const addDays = (value, days) => new Date(value.getFullYear(), value.getMonth(), value.getDate() + days, 12);
  class TeamDataError extends Error {}

  function periodRange(period = "month", today = new Date()) {
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
    let start = new Date(end.getFullYear(), end.getMonth(), 1, 12);
    let final = end;
    if (period === "today") start = end;
    else if (period === "week") start = addDays(end, -((end.getDay() + 6) % 7));
    else if (period === "lastMonth") {
      start = new Date(end.getFullYear(), end.getMonth() - 1, 1, 12);
      final = new Date(end.getFullYear(), end.getMonth(), 0, 12);
    }
    return { startDate: dateInput(start), endDate: dateInput(final) };
  }

  function validDateRange(start, end) {
    const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
      && !Number.isNaN(new Date(`${value}T12:00:00`).getTime())
      && dateInput(new Date(`${value}T12:00:00`)) === value;
    return valid(start) && valid(end) && start <= end;
  }

  function storesForProfile(stores, profile) {
    const unique = new Map();
    const ownStoreId = text(profile.storeId || profile.store_id);
    (Array.isArray(stores) ? stores : []).forEach((store) => {
      const id = text(store?.id || store?.store_id);
      if (!id || (profile.role === "store" && id !== ownStoreId)) return;
      unique.set(id, { id, name: text(store.name || store.store_name || "Loja") });
    });
    return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  function identityFor(row) {
    return JSON.stringify([row.storeId, row.professionalId ? ["id", row.professionalId] : ["name", row.name]]);
  }

  function requiredNumber(value, { integer = false } = {}) {
    if (value === undefined || value === null || value === "") throw new TeamDataError("A resposta veio incompleta. Atualize a análise para carregar todos os valores.");
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || (integer && !Number.isInteger(number))) throw new TeamDataError("Os valores recebidos estão inconsistentes. Atualize a análise.");
    return number;
  }

  function aggregate(rows) {
    const metrics = rows.reduce((result, row) => ({
      total: result.total + row.total,
      purchases: result.purchases + row.purchases,
      budgets: result.budgets + row.budgets,
      other: result.other + row.other,
      revenueCents: result.revenueCents + Math.round(row.revenue * 100),
      serviceCents: result.serviceCents + Math.round(row.serviceValue * 100),
    }), { total: 0, purchases: 0, budgets: 0, other: 0, revenueCents: 0, serviceCents: 0 });
    const revenue = metrics.revenueCents / 100;
    const serviceValue = metrics.serviceCents / 100;
    return { total: metrics.total, purchases: metrics.purchases, budgets: metrics.budgets, other: metrics.other, revenue, serviceValue,
      averageServiceValue: metrics.total ? serviceValue / metrics.total : 0,
      ticket: metrics.purchases ? revenue / metrics.purchases : 0,
      conversion: metrics.total ? (metrics.purchases / metrics.total) * 100 : 0 };
  }

  function normalizePayload(raw, allowedStores) {
    const payload = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    if (!payload || !Array.isArray(payload.stores) || !Array.isArray(payload.professionals) || !payload.metrics) {
      throw new TeamDataError("A análise não retornou todos os dados. Tente carregar novamente.");
    }
    const allowed = new Map(allowedStores.map((store) => [store.id, store]));
    const returnedStores = new Set();
    payload.stores.forEach((store) => {
      const id = text(store.id || store.store_id);
      if (!allowed.has(id)) throw new TeamDataError("A resposta contém uma loja fora do acesso atual. Reabra a análise.");
      returnedStores.add(id);
    });
    if (allowedStores.some((store) => !returnedStores.has(store.id))) throw new TeamDataError("Os dados de algumas lojas não foram carregados. Tente novamente para ver o total completo.");
    const identities = new Set();
    const rows = payload.professionals.map((item) => {
      const storeId = text(item.store_id);
      if (!allowed.has(storeId)) throw new TeamDataError("A resposta contém um funcionário fora das lojas autorizadas. Reabra a análise.");
      const row = {
        storeId, storeName: allowed.get(storeId).name,
        professionalId: text(item.professional_id), name: text(item.name || "Sem responsável"),
        total: requiredNumber(item.total, { integer: true }), purchases: requiredNumber(item.purchases, { integer: true }),
        budgets: requiredNumber(item.budgets, { integer: true }), other: requiredNumber(item.other, { integer: true }),
        revenue: requiredNumber(item.revenue), serviceValue: requiredNumber(item.service_value),
      };
      if (row.purchases + row.budgets + row.other !== row.total) throw new TeamDataError("As contagens recebidas estão inconsistentes. Atualize a análise.");
      row.key = identityFor(row);
      if (identities.has(row.key)) throw new TeamDataError("Há funcionários duplicados na resposta. Atualize a análise.");
      identities.add(row.key);
      return { ...row, averageServiceValue: row.total ? row.serviceValue / row.total : 0, ticket: row.purchases ? row.revenue / row.purchases : 0 };
    });
    const total = aggregate(rows);
    [["total", "total"], ["purchases", "purchases"], ["revenue", "revenue"], ["service_value", "serviceValue"]].forEach(([remote, local]) => {
      const expected = requiredNumber(payload.metrics[remote], { integer: ["total", "purchases"].includes(remote) });
      if (Math.abs(expected - total[local]) > 0.005) throw new TeamDataError("O resumo e os funcionários não estão completos. Atualize para conferir o total correto.");
    });
    return rows;
  }

  function filteredRows(state) {
    const query = normalize(state.search);
    const sort = state.sort;
    return state.rows.filter((row) => (!state.storeId || row.storeId === state.storeId)
      && (!query || normalize(`${row.name} ${row.storeName}`).includes(query))).sort((a, b) => {
      const difference = sort === "name" ? 0 : sort === "total" ? b.total - a.total : sort === "service" ? b.serviceValue - a.serviceValue : b.revenue - a.revenue;
      return difference || a.name.localeCompare(b.name, "pt-BR") || a.storeName.localeCompare(b.storeName, "pt-BR") || a.key.localeCompare(b.key);
    });
  }

  function rankedStores(state) {
    const query = normalize(state.storeSearch ?? state.search);
    const sort = state.storeSort ?? state.sort;
    const metricKey = { revenue: "revenue", service: "serviceValue", total: "total", purchases: "purchases", conversion: "conversion" }[sort] || "revenue";
    const members = new Map(state.stores.map((store) => [store.id, []]));
    state.rows.forEach((row) => { members.get(row.storeId)?.push(row); });
    return state.stores
      .filter((store) => (!state.storeId || store.id === state.storeId) && (!query || normalize(store.name).includes(query)))
      .map((store) => ({ id: store.id, name: store.name, ...aggregate(members.get(store.id)), employeeCount: members.get(store.id).length }))
      .sort((a, b) => (sort === "name" ? 0 : b[metricKey] - a[metricKey])
        || (sort === "name" ? 0 : b.revenue - a.revenue)
        || a.name.localeCompare(b.name, "pt-BR") || a.id.localeCompare(b.id))
      .map((store, index) => ({ ...store, rank: index + 1 }));
  }

  function storeRankingCriterion(state) {
    const sort = state.storeSort || "revenue";
    const definitions = {
      revenue: { key: "revenue", label: "Faturamento", format: currency },
      service: { key: "serviceValue", label: "Valor dos atendimentos", format: currency },
      total: { key: "total", label: "Atendimentos", format: String },
      purchases: { key: "purchases", label: "Compras", format: String },
      conversion: { key: "conversion", label: "Conversão", format: (value) => `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(value)}%` },
    };
    return definitions[sort] || definitions.revenue;
  }

  function storeRankingMarkup(stores, state) {
    const criterion = storeRankingCriterion(state);
    const criteriaLabel = state.storeSort === "name" ? "nome da loja" : criterion.label.toLowerCase();
    const rows = stores.map((store) => {
      const indicators = [
        ["revenue", "Faturamento", currency(store.revenue)], ["total", "Atendimentos", store.total],
        ["purchases", "Compras", store.purchases], ["conversion", "Conversão", `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(store.conversion)}%`],
      ].filter(([key]) => key !== criterion.key);
      return `<li><button class="team-store-row" type="button" data-team-store-id="${escapeHtml(store.id)}" aria-label="Analisar loja ${escapeHtml(store.name)}"><span class="team-store-position" aria-label="Posição ${store.rank}">${store.rank}</span><span class="team-store-content"><span class="team-store-row-heading"><span class="team-store-identity"><strong>${escapeHtml(store.name)}</strong><small>${store.employeeCount} ${store.employeeCount === 1 ? "responsável" : "responsáveis"}${store.total ? " no recorte" : " · sem movimento no período"}</small></span><span class="team-store-primary"><small>${criterion.label}</small><b>${escapeHtml(criterion.format(store[criterion.key]))}</b></span></span><span class="team-store-metrics">${indicators.map(([, label, value]) => `<span><small>${label}</small><b>${escapeHtml(value)}</b></span>`).join("")}</span></span><i class="fa-solid fa-chevron-right team-store-arrow" aria-hidden="true"></i></button></li>`;
    }).join("");
    return `<section class="team-store-ranking" aria-label="Ranking das lojas"><header class="team-store-ranking-header"><div><h3>Ranking das lojas</h3><span>Ordenado por ${escapeHtml(criteriaLabel)} · ${stores.length} loja${stores.length === 1 ? "" : "s"}</span></div><small>Selecione uma loja para ver seus resultados e sua equipe.</small></header>${rows ? `<ol class="team-store-rank-list">${rows}</ol>` : '<div class="team-analysis-status is-empty"><strong>Nenhuma loja encontrada</strong><span>Ajuste a busca ou o filtro de loja.</span></div>'}</section>`;
  }

  function storeResultsMarkup(state) {
    const stores = rankedStores(state);
    const selectedStore = stores.find((store) => store.id === state.selectedStoreId);
    const employees = selectedStore ? state.rows.filter((row) => row.storeId === selectedStore.id) : [];
    const selected = employees.find((row) => row.key === state.selectedKey);
    const metrics = aggregate(selected ? [selected] : selectedStore ? [selectedStore] : stores);
    const scope = selected ? `${selected.name} · ${selectedStore.name}` : selectedStore?.name || state.agencyName || "Todas as lojas selecionadas";
    const heading = selected ? "Funcionário selecionado" : selectedStore ? "Resultados da loja" : "Comparativo entre lojas";
    const back = selected
      ? '<button class="team-analysis-button is-secondary" type="button" data-team-action="all"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i>Voltar à loja</button>'
      : selectedStore ? '<button class="team-analysis-button is-secondary" type="button" data-team-action="stores-all"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i>Voltar ao ranking</button>' : `<span class="team-analysis-result-count">${stores.length} loja${stores.length === 1 ? "" : "s"}</span>`;
    const scopeMarkup = `<div class="team-analysis-scope"><div><small>${heading}</small><h3 tabindex="-1" data-team-scope-focus>${escapeHtml(scope)}</h3><span>${dateLabel(state.startDate)} a ${dateLabel(state.endDate)}${!selectedStore && state.storeSearch ? ` · Busca: ${escapeHtml(state.storeSearch)}` : ""}</span></div>${back}</div>`;
    const detail = selected ? `<p class="team-analysis-detail-note">Valores exclusivos de ${escapeHtml(selected.name)}, na ${escapeHtml(selectedStore.name)}.</p>`
      : selectedStore ? `<section aria-label="Equipe da loja"><h3>Equipe desta loja</h3>${employees.length ? `<ul class="team-analysis-people" aria-label="Desempenho por funcionário desta loja">${employees.map(personMarkup).join("")}</ul>` : '<p class="team-analysis-detail-note">Nenhum funcionário ou atendimento registrado para esta loja no período.</p>'}</section>`
        : storeRankingMarkup(stores, state);
    return `${scopeMarkup}${metricMarkup(metrics)}${detail}`;
  }

  function metricMarkup(metrics) {
    const definitions = [
      ["Faturamento em compras", metrics.revenue, "Valor das compras registradas", "fa-bag-shopping"],
      ["Valor dos atendimentos", metrics.serviceValue, `${metrics.total} atendimentos no período`, "fa-receipt"],
      ["Média por atendimento", metrics.averageServiceValue, "Valor dos atendimentos ÷ quantidade", "fa-chart-simple"],
      ["Ticket médio de compra", metrics.ticket, `${metrics.purchases} compras no período`, "fa-chart-line"],
    ];
    return `<div class="team-analysis-kpis">${definitions.map(([label, value, helper, icon]) => `<article class="team-analysis-kpi"><span><i class="fa-solid ${icon}" aria-hidden="true"></i>${label}</span><strong>${currency(value)}</strong><small>${helper}</small></article>`).join("")}</div>
      <div class="team-analysis-counts" aria-label="Quantidades no período">${[["Atendimentos", metrics.total], ["Compras", metrics.purchases], ["Orçamentos", metrics.budgets], ["Outros", metrics.other], ["Conversão", `${Math.round(metrics.conversion)}%`]].map(([label, value]) => `<span><strong>${value}</strong><small>${label}</small></span>`).join("")}</div>`;
  }

  function personMarkup(row) {
    const financial = [["Valor dos atendimentos", row.serviceValue], ["Média por atendimento", row.averageServiceValue], ["Ticket médio de compra", row.ticket]];
    return `<li><button class="team-analysis-person" type="button" data-team-professional-key="${escapeHtml(row.key)}" aria-label="Analisar ${escapeHtml(row.name)} · ${escapeHtml(row.storeName)}">
      <span class="team-analysis-person-heading"><span class="team-analysis-person-identity"><strong>${escapeHtml(row.name)}</strong><small><i class="fa-solid fa-store" aria-hidden="true"></i>${escapeHtml(row.storeName)}</small>${!row.professionalId ? '<em>Histórico sem vínculo</em>' : ""}</span><i class="fa-solid fa-chevron-right team-analysis-person-arrow" aria-hidden="true"></i></span>
      <span class="team-analysis-person-values"><span class="team-analysis-person-main"><span class="team-analysis-person-revenue"><small>Faturamento</small><b>${currency(row.revenue)}</b></span><span class="team-analysis-person-counts"><span><b>${row.total}</b><small>Atendimentos</small></span><span><b>${row.purchases}</b><small>Compras</small></span></span></span><span class="team-analysis-person-financial">${financial.map(([label, value]) => `<span><small>${label}</small><b>${currency(value)}</b></span>`).join("")}</span></span>
    </button></li>`;
  }

  function resultsMarkup(state) {
    if (state.loading) return `<div class="team-analysis-status" role="status"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i><strong>Carregando a equipe</strong><span>${state.agencyName ? `Conferindo os dados das lojas de ${escapeHtml(state.agencyName)}.` : "Conferindo os dados de todas as lojas selecionadas."}</span></div>`;
    if (state.error) return `<div class="team-analysis-status is-error" role="alert"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><strong>Não foi possível carregar a análise completa</strong><span>${escapeHtml(state.error)}</span><button type="button" class="team-analysis-button" data-team-action="retry">Tentar novamente</button></div>`;
    if (!state.stores.length) return `<div class="team-analysis-status"><strong>Nenhuma loja disponível</strong><span>Selecione uma loja com acesso a Atendimentos para analisar a equipe.</span></div>`;
    if (state.view === "stores") return storeResultsMarkup(state);
    const rows = filteredRows(state);
    const selected = state.selectedKey ? state.rows.find((row) => row.key === state.selectedKey) : null;
    const metrics = aggregate(selected ? [selected] : rows);
    const storeName = state.stores.find((store) => store.id === state.storeId)?.name || state.agencyName || "Todas as lojas";
    const scope = selected ? `${selected.name} · ${selected.storeName}` : storeName;
    const scopeMarkup = `<div class="team-analysis-scope"><div><small>${selected ? "Funcionário selecionado" : "Visão geral da equipe"}</small><h3 tabindex="-1" data-team-scope-focus>${escapeHtml(scope)}</h3><span>${dateLabel(state.startDate)} a ${dateLabel(state.endDate)}${!selected && state.search ? ` · Busca: ${escapeHtml(state.search)}` : ""}</span></div>${selected ? '<button class="team-analysis-button is-secondary" type="button" data-team-action="all"><i class="fa-solid fa-users" aria-hidden="true"></i>Todos os funcionários</button>' : `<span class="team-analysis-result-count">${rows.length} funcionário${rows.length === 1 ? "" : "s"}</span>`}</div>`;
    const list = selected ? `<p class="team-analysis-detail-note"><i class="fa-solid fa-user-check" aria-hidden="true"></i>Valores exclusivos de ${escapeHtml(selected.name)}, na ${escapeHtml(selected.storeName)}.</p>` : rows.length ? `<ul class="team-analysis-people" aria-label="Desempenho por funcionário">${rows.map(personMarkup).join("")}</ul>` : `<div class="team-analysis-status is-empty"><strong>Nenhum funcionário encontrado</strong><span>${state.search ? "Ajuste a busca ou a loja selecionada." : "Não há funcionários ou registros nesta seleção."}</span></div>`;
    return `${scopeMarkup}${metricMarkup(metrics)}${list}`;
  }

  function markup(state) {
    const periodOptions = [["month", "Mês atual"], ["today", "Hoje"], ["week", "Esta semana"], ["lastMonth", "Mês passado"], ["custom", "Personalizado"]];
    const control = (label, input, className = "") => `<label class="team-analysis-field ${className}"><span>${label}</span>${input}</label>`;
    const options = (values, selected) => values.map(([value, label]) => `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`).join("");
    const storesView = state.view === "stores";
    const allStoresLabel = state.agencyId || state.agencyName ? "Todas as lojas da agência" : "Todas as lojas";
    const sortOptions = storesView
      ? [["revenue", "Maior faturamento"], ["total", "Mais atendimentos"], ["purchases", "Mais compras"], ["conversion", "Maior conversão"], ["service", "Maior valor de atendimentos"], ["name", "Nome da loja"]]
      : [["revenue", "Maior faturamento"], ["service", "Maior valor de atendimentos"], ["total", "Mais atendimentos"], ["name", "Nome do funcionário"]];
    return `<section class="team-analysis"><header class="team-analysis-header"><div><p class="eyebrow">Análise da operação</p><h2>Desempenho geral</h2><p>Atendimentos • ${escapeHtml(state.agencyName || "Todas as lojas")}</p></div><button class="team-analysis-button is-secondary" type="button" data-team-action="refresh" aria-label="Atualizar desempenho da equipe"><i class="fa-solid fa-rotate" aria-hidden="true"></i>Atualizar</button></header>
      <div class="team-analysis-comparison" role="group" aria-label="Comparar desempenho"><button type="button" data-team-view="professionals" aria-pressed="${String(!storesView)}"><i class="fa-solid fa-users" aria-hidden="true"></i>Funcionários</button><button type="button" data-team-view="stores" aria-pressed="${String(storesView)}"><i class="fa-solid fa-ranking-star" aria-hidden="true"></i>Ranking das lojas</button></div>
      <details class="team-analysis-filter-panel" data-team-filter-panel${state.filtersOpen ? " open" : ""}><summary><span><strong>Período e filtros</strong><small>${dateLabel(state.startDate)} a ${dateLabel(state.endDate)}</small></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary><form class="team-analysis-filters" data-team-filters>
        ${control("Período", `<select name="period">${options(periodOptions, state.draftPeriod)}</select>`)}
        ${control("Data inicial", `<input name="startDate" type="date" value="${state.draftStartDate}" required />`)}
        ${control("Data final", `<input name="endDate" type="date" value="${state.draftEndDate}" required />`)}
        ${control("Loja", `<select name="storeId"><option value="">${allStoresLabel}</option>${state.stores.map((store) => `<option value="${escapeHtml(store.id)}"${state.storeId === store.id ? " selected" : ""}>${escapeHtml(store.name)}</option>`).join("")}</select>`)}
        ${control(storesView ? "Buscar loja" : "Buscar funcionário ou loja", `<input name="search" type="search" value="${escapeHtml(storesView ? state.storeSearch : state.search)}" placeholder="${storesView ? "Nome da loja" : "Nome do funcionário ou da loja"}" autocomplete="off" />`, "is-search")}
        ${control("Ordenar por", `<select name="sort">${options(sortOptions, storesView ? state.storeSort : state.sort)}</select>`, "is-sort")}
        <button class="team-analysis-button team-analysis-apply" type="submit"><i class="fa-solid fa-filter" aria-hidden="true"></i>Aplicar período</button>
        <p class="team-analysis-filter-error" data-team-filter-error role="alert"></p>
      </form></details><div class="team-analysis-results" data-team-results aria-live="polite" aria-busy="${state.loading}">${resultsMarkup(state)}</div></section>`;
  }

  function current(state) {
    return !state.destroyed && states.get(state.root) === state && state.root.isConnected !== false;
  }

  function render(state) {
    if (!current(state)) return;
    state.root.innerHTML = markup(state);
    if (state.loading) state.root.setAttribute("aria-busy", "true");
    else state.root.removeAttribute("aria-busy");
  }

  function renderResults(state) {
    if (!current(state)) return;
    const results = state.root.querySelector("[data-team-results]");
    if (results) results.innerHTML = resultsMarkup(state);
    else render(state);
  }

  async function load(state) {
    const generation = ++state.generation;
    state.loading = true;
    state.error = "";
    render(state);
    try {
      if (!state.stores.length) { state.rows = []; return { status: "empty" }; }
      const raw = await state.rpc("lc_get_team_performance_v1", { p_start_date: state.startDate, p_end_date: state.endDate, p_store_ids: state.stores.map((store) => store.id) });
      if (!current(state) || generation !== state.generation) return { status: "superseded" };
      state.rows = normalizePayload(raw, state.stores);
      if (state.selectedKey && !state.rows.some((row) => row.key === state.selectedKey)) state.selectedKey = "";
      return { status: "ready" };
    } catch (error) {
      if (!current(state) || generation !== state.generation) return { status: "superseded" };
      state.error = error instanceof TeamDataError ? error.message : "Não foi possível atualizar os dados da equipe. Tente novamente.";
      state.rows = [];
      return { status: "error" };
    } finally {
      if (current(state) && generation === state.generation) {
        state.loading = false;
        render(state);
      }
    }
  }

  function resolveRoot(target) {
    return typeof target === "string" ? document.querySelector(target) : target;
  }

  function destroy(target) {
    const root = resolveRoot(target);
    const state = root && states.get(root);
    if (!state) return false;
    state.destroyed = true;
    state.generation += 1;
    Object.entries(state.listeners).forEach(([event, handler]) => root.removeEventListener(event, handler, event === "toggle"));
    states.delete(root);
    root.removeAttribute("aria-busy");
    root.classList.remove("team-analysis-host");
    root.replaceChildren();
    return true;
  }

  async function mount({ root: target, profile = {}, stores = [], agencyId = "", agencyName = "", rpc, notify } = {}) {
    const root = resolveRoot(target);
    if (!root || typeof root.addEventListener !== "function") return { status: "error" };
    if (typeof rpc !== "function") {
      root.innerHTML = '<div class="team-analysis-status is-error" role="alert"><strong>Análise indisponível</strong><span>Reabra esta área para conectar os dados da equipe.</span></div>';
      return { status: "error" };
    }
    profile = profile || {};
    agencyId = text(agencyId).trim();
    agencyName = text(agencyName).trim();
    const scopedStores = storesForProfile(stores, profile);
    const key = JSON.stringify([text(profile.id || profile.user_id), text(profile.role), text(profile.sessionToken || profile.session_token), agencyId, scopedStores.map((store) => store.id).sort()]);
    const previous = states.get(root);
    if (previous?.key === key && !previous.destroyed) {
      previous.rpc = rpc;
      previous.notify = notify;
      if (previous.agencyName !== agencyName) {
        previous.agencyName = agencyName;
        render(previous);
      }
      return previous.promise;
    }
    destroy(root);
    const state = { root, key, rpc, notify, stores: scopedStores, profile, agencyId, agencyName, rows: [], ...periodRange(), period: "month", search: "", sort: "revenue", storeId: "", selectedKey: "", view: "professionals", storeSearch: "", storeSort: "revenue", selectedStoreId: "", generation: 0, loading: true, error: "", destroyed: false, listeners: {}, promise: null };
    Object.assign(state, { draftStartDate: state.startDate, draftEndDate: state.endDate, draftPeriod: state.period,
      filtersOpen: typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 701px)").matches : true });
    states.set(root, state);
    root.classList.add("team-analysis-host");
    state.listeners.click = (event) => {
      const view = event.target.closest("[data-team-view]")?.dataset.teamView;
      if (["professionals", "stores"].includes(view)) {
        if (state.view === view) return;
        state.view = view;
        state.selectedKey = "";
        state.selectedStoreId = "";
        render(state);
        root.querySelector(`[data-team-view="${view}"]`)?.focus({ preventScroll: true });
        return;
      }
      const store = event.target.closest("[data-team-store-id]");
      if (state.view === "stores" && store && rankedStores(state).some((row) => row.id === store.dataset.teamStoreId)) {
        state.selectedStoreId = store.dataset.teamStoreId;
        state.selectedKey = "";
        renderResults(state);
        root.querySelector("[data-team-scope-focus]")?.focus({ preventScroll: true });
        return;
      }
      const person = event.target.closest("[data-team-professional-key]");
      if (person && state.rows.some((row) => row.key === person.dataset.teamProfessionalKey
        && (state.view !== "stores" || row.storeId === state.selectedStoreId))) {
        state.selectedKey = person.dataset.teamProfessionalKey;
        renderResults(state);
        root.querySelector("[data-team-scope-focus]")?.focus({ preventScroll: true });
        return;
      }
      const action = event.target.closest("[data-team-action]")?.dataset.teamAction;
      if (action === "all") { state.selectedKey = ""; renderResults(state); root.querySelector("[data-team-scope-focus]")?.focus({ preventScroll: true }); }
      else if (action === "stores-all") { state.selectedKey = ""; state.selectedStoreId = ""; renderResults(state); root.querySelector("[data-team-scope-focus]")?.focus({ preventScroll: true }); }
      else if (action === "retry" || action === "refresh") state.promise = load(state);
    };
    state.listeners.input = (event) => {
      if (event.target.name !== "search") return;
      if (state.view === "stores") state.storeSearch = event.target.value;
      else state.search = event.target.value;
      state.selectedKey = "";
      state.selectedStoreId = "";
      renderResults(state);
    };
    state.listeners.change = (event) => {
      const { name, value } = event.target;
      if (name === "sort") {
        if (state.view === "stores") state.storeSort = ["revenue", "total", "purchases", "conversion", "service", "name"].includes(value) ? value : "revenue";
        else state.sort = value;
        renderResults(state);
      }
      else if (name === "storeId") {
        state.storeId = state.stores.some((store) => store.id === value) ? value : "";
        state.selectedKey = "";
        state.selectedStoreId = "";
        renderResults(state);
      } else if (name === "period" && value !== "custom") {
        state.period = ["month", "today", "week", "lastMonth"].includes(value) ? value : "month";
        Object.assign(state, periodRange(state.period));
        Object.assign(state, { draftStartDate: state.startDate, draftEndDate: state.endDate, draftPeriod: state.period });
        state.promise = load(state);
      } else if (name === "startDate" || name === "endDate" || name === "period") {
        if (name === "startDate") state.draftStartDate = value;
        if (name === "endDate") state.draftEndDate = value;
        state.draftPeriod = "custom";
        const selector = root.querySelector('select[name="period"]');
        if (selector) selector.value = "custom";
      }
    };
    state.listeners.submit = (event) => {
      if (!event.target.matches("[data-team-filters]")) return;
      event.preventDefault();
      const data = new FormData(event.target);
      const startDate = text(data.get("startDate"));
      const endDate = text(data.get("endDate"));
      if (!validDateRange(startDate, endDate)) {
        const feedback = root.querySelector("[data-team-filter-error]");
        if (feedback) feedback.textContent = "Informe datas válidas, com a data inicial antes ou igual à final.";
        event.target.querySelector('[name="startDate"]')?.focus();
        return;
      }
      state.startDate = startDate;
      state.endDate = endDate;
      state.period = text(data.get("period")) || "custom";
      Object.assign(state, { draftStartDate: startDate, draftEndDate: endDate, draftPeriod: state.period });
      state.promise = load(state);
    };
    state.listeners.toggle = (event) => {
      if (event.target.matches?.("[data-team-filter-panel]")) state.filtersOpen = event.target.open;
    };
    Object.entries(state.listeners).forEach(([event, handler]) => root.addEventListener(event, handler, event === "toggle"));
    state.promise = load(state);
    return state.promise;
  }

  window.TeamAnalysisModule = { mount, destroy };
})();
