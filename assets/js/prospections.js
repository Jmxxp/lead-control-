(() => {
  "use strict";

  const root = document.querySelector("#prospectionView");
  if (!root) return;

  const PROBABILITIES = {
    red: { label: "Improvável", color: "#c43d59" },
    yellow: { label: "Pouco provável", color: "#d48616" },
    blue: { label: "Provável", color: "#2f80ed" },
    green: { label: "Muito provável", color: "#16855f" },
  };
  const STORE_COLORS = ["#16855f", "#2f80ed", "#7c5ce7", "#d48616", "#c43d59", "#168a91", "#55585f"];
  const DEFAULT_SETTINGS = Object.freeze({
    dailyGoal: 15,
    bonusMinimum: 300,
    bonusAmount: 20,
    bonusPaymentWeekday: 1,
    accentColor: "#16855f",
    logoBackgroundColor: "#ffffff",
  });
  const BONUS_PAYMENT_WEEKDAYS = Object.freeze([
    [1, "Segunda-feira"],
    [2, "Terça-feira"],
    [3, "Quarta-feira"],
    [4, "Quinta-feira"],
    [5, "Sexta-feira"],
    [6, "Sábado"],
    [7, "Domingo"],
  ]);
  const BONUS_ALL_STORES = "all-stores";
  const ATTENDANCE_TYPES = Object.freeze({
    all: { label: "Todos os tipos", icon: "fa-layer-group" },
    budget: { label: "Orçamentos", singular: "Orçamento", icon: "fa-file-invoice-dollar" },
    purchase: { label: "Compras", singular: "Compra", icon: "fa-bag-shopping" },
    other: { label: "Outros", singular: "Outro", icon: "fa-ellipsis" },
  });

  let bridge = null;
  let active = false;
  let loading = false;
  let upgradePreview = false;
  let archiveProspects = [];
  let prospects = [];
  let settings = [];
  let professionals = [];
  let tagCategories = [];
  let tags = [];
  let selectedStoreId = "";
  let selectedAgencyId = "";
  let editingId = "";
  let dashboardPeriod = "today";
  let listPeriod = "today";
  let listStartDate = "";
  let listEndDate = "";
  let listSearch = "";
  let listStatus = "all";
  let listProbability = "all";
  let listProfessional = "all";
  let listTag = "all";
  let listContact = "all";
  let listSort = "recent";
  let filtersOpen = false;
  let listMode = "records";
  let attendanceListState = null;
  let attendanceListRequest = 0;
  let prospectPrefill = null;
  let calendarDate = new Date();
  let analysisStoreId = "";
  let analysisStartDate = "";
  let analysisEndDate = "";
  let analysisPeriod = "monthly";
  let analysisProfessionalId = "all";
  let analysisQueryFilters = createAnalysisQueryFilters();
  let analysisFiltersOpen = null;
  let analysisRecordFilters = null;
  let analysisRecordReturnFocus = null;
  let bonusStoreId = "";
  let bonusStartDate = "";
  let bonusEndDate = "";
  let bonusProfessionalId = "all";
  let weeklyBonusSummary = [];
  let weeklyBonusSummaryAvailable = true;
  let bonusPurchases = [];
  let bonusRequest = 0;
  let pendingPurchaseId = "";
  let importDraft = null;
  let configurationSession = null;
  let pendingConfigurationTransition = null;
  let configurationNeedsRefresh = false;
  let workspaceResizeObserver = null;
  let workspaceResizeFrame = 0;
  const embeddedAnalysisStates = new WeakMap();

  const escapeHtml = (value) => String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

  const normalize = (value) => String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

  const onlyDigits = (value) => String(value || "").replace(/\D/g, "");

  function canonicalPhoneDigits(value) {
    const raw = String(value || "").trim();
    const hasInternationalPrefix = /^(\+|00)/.test(raw);
    let digits = onlyDigits(raw);
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (hasInternationalPrefix) return digits.length >= 8 && digits.length <= 15 ? digits : "";
    if (digits.startsWith("0") && [11, 12].includes(digits.length)) digits = digits.slice(1);
    if ([10, 11].includes(digits.length)) digits = `55${digits}`;
    const isBrazilianCanonical = digits.startsWith("55") && [12, 13].includes(digits.length);
    const isInternational = digits.length > 11 && digits.length <= 15;
    return isBrazilianCanonical || isInternational ? digits : "";
  }

  function formatBrazilianPhone(value) {
    const digits = onlyDigits(value).slice(0, 11);
    if (digits.length <= 2) return digits;
    if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
    if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }

  function formatPhone(value) {
    const raw = String(value || "").trim();
    if (raw === "+") return raw;
    const digits = onlyDigits(raw).slice(0, 15);
    if (!digits) return "";
    const withoutInternationalPrefix = digits.startsWith("00") ? digits.slice(2) : digits;
    if (withoutInternationalPrefix.startsWith("55") && [12, 13].includes(withoutInternationalPrefix.length)) {
      return formatBrazilianPhone(withoutInternationalPrefix.slice(2));
    }
    if (/^(\+|00)/.test(raw) || withoutInternationalPrefix.length > 11) return `+${withoutInternationalPrefix}`;
    return formatBrazilianPhone(withoutInternationalPrefix);
  }

  function formatCpf(value) {
    const digits = onlyDigits(value).slice(0, 11);
    if (digits.length <= 3) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
    if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }

  function parseMoney(value) {
    let normalized = String(value || "").replace(/[^\d,.-]/g, "").trim();
    if (normalized.includes(",") && normalized.includes(".")) normalized = normalized.replace(/\./g, "").replace(",", ".");
    else if (normalized.includes(",")) normalized = normalized.replace(",", ".");
    const amount = Number(normalized);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
  }

  const formatCurrency = (value) => new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(Number(value || 0));

  const formatDateTime = (value) => value
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value))
    : "—";

  const formatDate = (value) => value
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(new Date(value))
    : "—";

  const formatInputDateDisplay = (value) => value
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(new Date(`${value}T12:00:00`))
    : "—";

  const formatDateTimeWithWeekday = (value) => value
    ? `${new Intl.DateTimeFormat("pt-BR", { weekday: "short" }).format(new Date(value)).replace(".", "")}, ${formatDateTime(value)}`
    : "—";

  function startOfDay(value = new Date()) {
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date;
  }

  function addDays(value, amount) {
    const date = new Date(value);
    date.setDate(date.getDate() + amount);
    return date;
  }

  function startOfWeek(value = new Date()) {
    const date = startOfDay(value);
    const day = date.getDay();
    date.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
    return date;
  }

  function startOfMonth(value = new Date()) {
    const date = new Date(value);
    return new Date(date.getFullYear(), date.getMonth(), 1);
  }

  function addMonths(value, amount) {
    const date = new Date(value);
    return new Date(date.getFullYear(), date.getMonth() + amount, 1);
  }

  function formatDateInput(value) {
    const date = new Date(value);
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function dateRange(startValue, endValue) {
    const start = startValue ? startOfDay(new Date(`${startValue}T12:00:00`)) : null;
    const end = endValue ? addDays(startOfDay(new Date(`${endValue}T12:00:00`)), 1) : null;
    return { start, end };
  }

  function createAttendanceListState(storeId = "") {
    const today = startOfDay(new Date());
    return {
      storeId: String(storeId || ""),
      search: "",
      tag: "budget",
      startDate: formatDateInput(startOfMonth(today)),
      endDate: formatDateInput(today),
      rows: [],
      total: 0,
      hasMore: false,
      loading: false,
      loaded: false,
      error: "",
    };
  }

  function ensureAttendanceListState(storeId = selectedStoreId) {
    const safeStoreId = String(storeId || "");
    if (!attendanceListState || attendanceListState.storeId !== safeStoreId) {
      attendanceListRequest += 1;
      attendanceListState = createAttendanceListState(safeStoreId);
    }
    return attendanceListState;
  }

  function normalizePhoneKey(value) {
    return canonicalPhoneDigits(value);
  }

  function phoneDigits(value) {
    return canonicalPhoneDigits(value);
  }

  function attendanceType(value) {
    const normalized = normalize(value);
    if (["purchase", "compra", "comprou", "venda", "sale"].includes(normalized)) return "purchase";
    if (["budget", "orcamento", "cotacao", "quote"].includes(normalized)) return "budget";
    return "other";
  }

  function mapAttendanceOpportunity(row = {}, index = 0) {
    const rawPhoneSource = String(row.phone || row.customer_phone || "").trim();
    const phoneSource = /^(\+|00)/.test(rawPhoneSource)
      ? rawPhoneSource
      : row.phone_normalized || rawPhoneSource;
    const tag = attendanceType(row.tag || row.tag_label || row.type);
    const links = row.links && typeof row.links === "object" ? row.links : {};
    const linkedProspection = links.prospection && typeof links.prospection === "object" ? links.prospection : {};
    const prospectionMatchCount = Number(
      links.prospection_match_count
      ?? links.prospection_candidates_count
      ?? row.prospection_match_count
      ?? 0,
    ) || 0;
    return {
      id: String(row.id || row.attendance_id || `${row.attended_at || row.created_at || "attendance"}-${index}`),
      storeId: String(row.store_id || row.storeId || ""),
      customerName: String(row.customer_name || row.customerName || row.name || "Cliente sem nome"),
      phone: formatPhone(phoneSource),
      phoneNormalized: canonicalPhoneDigits(phoneSource) || onlyDigits(phoneSource),
      cpf: formatCpf(row.customer_cpf || row.cpf || row.customerCpf || ""),
      description: String(row.description || row.notes || row.observations || ""),
      tag,
      tagLabel: String(row.tag_label || ATTENDANCE_TYPES[tag]?.singular || "Atendimento"),
      professionalId: String(row.professional_id || row.professionalId || ""),
      professionalName: String(row.professional_name || row.professional_name_snapshot || row.professionalName || "Não informado"),
      serviceValue: Number(row.service_value || row.serviceValue || 0),
      purchaseValue: Number(row.purchase_value || row.purchaseValue || 0),
      serviceOrder: String(row.service_order || row.serviceOrder || row.os || ""),
      attendedAt: row.attended_at || row.attendedAt || row.created_at || row.createdAt || "",
      linkedProspectId: String(linkedProspection.id || row.prospection_id || row.prospectionId || ""),
      prospectionMatchCount,
      prospectionAmbiguous: Boolean(
        prospectionMatchCount > 1
        || row.bonus_credit_status === "ambiguous_prospection",
      ),
    };
  }

  function unwrapAttendancePage(raw, requestedStoreId) {
    let payload = raw;
    if (Array.isArray(payload)) {
      payload = payload.length === 1 && payload[0] && typeof payload[0] === "object" && !Array.isArray(payload[0])
        ? payload[0]
        : { items: payload };
    }
    if (payload?.data && typeof payload.data === "object" && !payload.items && !payload.attendances) payload = payload.data;
    payload = payload && typeof payload === "object" ? payload : {};
    const responseStoreId = String(payload.store_id || payload.storeId || requestedStoreId || "");
    if (responseStoreId && responseStoreId !== requestedStoreId) throw new Error("A consulta retornou dados de outro cliente e foi bloqueada por segurança.");
    const items = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.attendances) ? payload.attendances : [];
    const rows = items
      .filter((row) => String(row?.store_id || row?.storeId || requestedStoreId) === requestedStoreId)
      .map((row, index) => mapAttendanceOpportunity({ ...row, store_id: row?.store_id || row?.storeId || requestedStoreId }, index));
    return {
      rows,
      total: Number(payload.total ?? rows.length) || 0,
      hasMore: Boolean(payload.has_more ?? payload.hasMore ?? (rows.length >= 50)),
    };
  }

  function prospectResolutionForAttendance(attendance) {
    const key = normalizePhoneKey(attendance?.phone || attendance?.phoneNormalized);
    const cpfKey = onlyDigits(attendance?.cpf);
    const storeProspects = prospects.filter((row) => row.storeId === attendance?.storeId);
    const identityMatches = storeProspects.filter((row) => (
      (key && normalizePhoneKey(row.phone) === key)
      || (cpfKey && onlyDigits(row.cpf) === cpfKey)
    ));
    const linkedProspect = attendance.linkedProspectId
      ? storeProspects.find((row) => row.id === attendance.linkedProspectId) || null
      : null;
    const matchCount = Math.max(Number(attendance.prospectionMatchCount || 0), identityMatches.length);
    if (attendance.prospectionAmbiguous || matchCount > 1) {
      return { prospect: null, ambiguous: true, count: matchCount };
    }
    return {
      prospect: linkedProspect || (identityMatches.length === 1 ? identityMatches[0] : null),
      ambiguous: false,
      count: linkedProspect || identityMatches.length === 1 ? 1 : 0,
    };
  }

  function isInOptionalRange(value, startValue, endValue) {
    if (!value) return false;
    const range = dateRange(startValue, endValue);
    const date = new Date(value);
    return (!range.start || date >= range.start) && (!range.end || date < range.end);
  }

  function initializeInsightDates() {
    const now = new Date();
    if (!analysisStartDate) analysisStartDate = formatDateInput(startOfMonth(now));
    if (!analysisEndDate) analysisEndDate = formatDateInput(now);
    if (!bonusStartDate) bonusStartDate = formatDateInput(startOfWeek(now));
    if (!bonusEndDate) bonusEndDate = formatDateInput(now);
  }

  function periodWindow(period = dashboardPeriod, now = new Date()) {
    if (period === "today") return { start: startOfDay(now), end: addDays(startOfDay(now), 1), label: "Hoje" };
    if (period === "week") {
      const start = startOfWeek(now);
      return { start, end: addDays(start, 7), label: "Esta semana" };
    }
    if (period === "lastWeek") {
      const end = startOfWeek(now);
      return { start: addDays(end, -7), end, label: "Semana passada" };
    }
    if (period === "lastMonth") {
      const end = startOfMonth(now);
      return { start: addMonths(end, -1), end, label: "Mês passado" };
    }
    if (period === "year") return { start: new Date(now.getFullYear(), 0, 1), end: new Date(now.getFullYear() + 1, 0, 1), label: "Este ano" };
    if (period === "all") return { start: null, end: null, label: "Todo o período" };
    const start = startOfMonth(now);
    return { start, end: addMonths(start, 1), label: "Este mês" };
  }

  function isInWindow(value, window) {
    if (!value) return false;
    const date = new Date(value);
    return (!window.start || date >= window.start) && (!window.end || date < window.end);
  }

  function percentage(value, total) {
    return total ? Math.round((Number(value || 0) / total) * 100) : 0;
  }

  function readableError(error) {
    const message = String(error?.message || error || "Não foi possível concluir a ação.");
    if (/lc_list_attendances/i.test(message)) {
      return "A consulta de Atendimentos ainda não está disponível no banco deste ambiente.";
    }
    if (/lc_(list|get|upsert|set|save|add|update|delete|reorder|import)_(prospection|prospec)/i.test(message) || /function .* does not exist/i.test(message)) {
      return "A estrutura do módulo de Prospecções ainda não foi instalada no banco principal.";
    }
    return message
      .replace(/^.*?raise exception\s*/i, "")
      .replace(/invalid input syntax.*$/i, "Dados inválidos.");
  }

  function normalizeRpcObject(raw) {
    if (Array.isArray(raw)) return raw[0] || {};
    return raw && typeof raw === "object" ? raw : {};
  }

  function mapProspect(row) {
    return {
      id: row.id,
      storeId: row.store_id,
      storeName: row.store_name || "Cliente",
      agencyId: row.technician_id || "",
      name: row.name || "",
      phone: row.phone || "",
      cpf: row.cpf || "",
      notes: row.notes || "",
      probability: PROBABILITIES[row.probability] ? row.probability : "blue",
      tagValues: Array.isArray(row.tags) ? row.tags : [],
      professionalId: row.professional_id || "",
      professionalName: row.professional_name || row.professional_name_snapshot || "",
      returnedAt: row.returned_at || null,
      purchasedAt: row.purchased_at || null,
      purchaseAmount: Number(row.purchase_amount || 0),
      purchaseOrder: row.purchase_order || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function mapBonusPurchase(row) {
    return {
      id: String(row.prospection_id || row.id || ""),
      storeId: String(row.store_id || ""),
      storeName: String(row.store_name || storeById(row.store_id)?.name || "Cliente"),
      name: String(row.customer_name || row.name || "Cliente"),
      professionalId: String(row.professional_id || ""),
      professionalName: String(row.professional_name || "Sem responsável"),
      purchasedAt: row.purchased_at || "",
      purchaseAmount: Number(row.purchase_amount || 0),
      purchaseOrder: String(row.purchase_order || ""),
      bonusMinimum: Number(row.bonus_minimum ?? settingsFor(row.store_id).bonusMinimum),
      bonusAmount: Number(row.bonus_amount ?? settingsFor(row.store_id).bonusAmount),
      bonusEligible: Boolean(row.bonus_eligible),
      bonusAwardedAmount: Number(row.bonus_awarded_amount || 0),
      bonusStatus: String(row.bonus_credit_status || ""),
    };
  }

  function mapWeeklyBonusSummary(row) {
    const paymentWeekday = Number(row.bonus_payment_weekday ?? DEFAULT_SETTINGS.bonusPaymentWeekday);
    return {
      storeId: String(row.store_id || ""),
      storeName: String(row.store_name || storeById(row.store_id)?.name || "Cliente"),
      weekStart: String(row.week_start || ""),
      weekEnd: String(row.week_end || ""),
      bonusPaymentWeekday: Number.isInteger(paymentWeekday) && paymentWeekday >= 1 && paymentWeekday <= 7
        ? paymentWeekday
        : DEFAULT_SETTINGS.bonusPaymentWeekday,
      paymentDate: String(row.payment_date || ""),
      purchaseCount: Math.max(0, Number(row.purchase_count || 0)),
      eligiblePurchaseCount: Math.max(0, Number(row.eligible_purchase_count || 0)),
      totalBonus: Math.max(0, Number(row.total_bonus || 0)),
    };
  }

  function mapSettings(row) {
    const paymentWeekday = Number(row.bonus_payment_weekday ?? DEFAULT_SETTINGS.bonusPaymentWeekday);
    return {
      storeId: row.store_id,
      revision: row.revision || "",
      dailyGoal: Number(row.daily_goal ?? DEFAULT_SETTINGS.dailyGoal),
      bonusMinimum: Number(row.bonus_minimum ?? DEFAULT_SETTINGS.bonusMinimum),
      bonusAmount: Number(row.bonus_amount ?? DEFAULT_SETTINGS.bonusAmount),
      bonusPaymentWeekday: Number.isInteger(paymentWeekday) && paymentWeekday >= 1 && paymentWeekday <= 7
        ? paymentWeekday
        : DEFAULT_SETTINGS.bonusPaymentWeekday,
      accentColor: row.accent_color || DEFAULT_SETTINGS.accentColor,
      logoBackgroundColor: row.logo_background_color || DEFAULT_SETTINGS.logoBackgroundColor,
    };
  }

  function mapProfessional(row) {
    return {
      id: row.id,
      storeId: row.store_id,
      name: row.name || "Profissional",
      active: row.is_active !== false,
    };
  }

  function mapTagCategory(row) {
    return {
      id: row.id,
      storeId: row.store_id,
      name: row.name || "Categoria",
      sortOrder: Number(row.sort_order || 0),
    };
  }

  function mapTag(row) {
    return {
      id: row.id,
      storeId: row.store_id,
      categoryId: row.category_id || "",
      label: row.label || "Etiqueta",
      sortOrder: Number(row.sort_order || 0),
    };
  }

  function storeHasAgencyAccess(store, agencyId) {
    const normalizedAgencyId = String(agencyId || "");
    if (!store || !normalizedAgencyId) return false;
    const agencyIds = Array.isArray(store.agencyIds)
      ? store.agencyIds
      : Array.isArray(store.agency_ids)
        ? store.agency_ids
        : [];
    if (agencyIds.some((id) => String(id) === normalizedAgencyId)) return true;
    return String(store.technicianId || store.technician_id || "") === normalizedAgencyId;
  }

  function scopedStores() {
    const allStores = bridge?.stores || [];
    if (bridge?.profile?.role === "store") return allStores.filter((store) => store.id === bridge.profile.storeId);
    if (bridge?.profile?.role === "technician") return allStores.filter((store) => storeHasAgencyAccess(store, bridge.profile.id));
    if (selectedAgencyId) return allStores.filter((store) => storeHasAgencyAccess(store, selectedAgencyId));
    return allStores;
  }

  function licensedScopedStores() {
    return scopedStores().filter((store) => store.prospectionEnabled !== false);
  }

  function isLicensedStore(storeId) {
    return Boolean(storeById(storeId)?.prospectionEnabled !== false && storeById(storeId));
  }

  function storeById(storeId) {
    return (bridge?.stores || []).find((store) => store.id === storeId) || null;
  }

  function canConfigureBonusPayment(store) {
    if (bridge?.profile?.role === "admin") return true;
    if (bridge?.profile?.role !== "technician" || !store) return false;
    return String(store.technicianId || store.technician_id || "") === String(bridge.profile.id || "");
  }

  function canUseAttendanceOpportunities(storeId = selectedStoreId) {
    const store = storeById(storeId || bridge?.profile?.storeId || "");
    if (bridge?.attendanceAccessGranted !== true || !store) return false;
    return store.attendanceEnabled === true || store.attendance_enabled === true;
  }

  function settingsFor(storeId) {
    return settings.find((row) => row.storeId === storeId) || { storeId, ...DEFAULT_SETTINGS };
  }

  function professionalsFor(storeId, includeInactive = false) {
    return professionals
      .filter((row) => row.storeId === storeId && (includeInactive || row.active))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  function tagsFor(storeId) {
    return tags.filter((row) => row.storeId === storeId).sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, "pt-BR"));
  }

  function categoriesFor(storeId) {
    return tagCategories.filter((row) => row.storeId === storeId).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "pt-BR"));
  }

  function prospectsFor(storeIds, period = dashboardPeriod) {
    const idSet = new Set(Array.isArray(storeIds) ? storeIds : [storeIds]);
    const window = periodWindow(period);
    return prospects.filter((row) => idSet.has(row.storeId) && isInWindow(row.createdAt, window));
  }

  function isBonusEligible(prospect) {
    if (typeof prospect.bonusEligible === "boolean") return prospect.bonusEligible;
    return Boolean(prospect.purchasedAt) && prospect.purchaseAmount >= settingsFor(prospect.storeId).bonusMinimum;
  }

  function bonusFor(rows) {
    return rows.reduce((sum, row) => sum + (isBonusEligible(row)
      ? Number(row.bonusAwardedAmount ?? row.bonusAmount ?? settingsFor(row.storeId).bonusAmount)
      : 0), 0);
  }

  function metricsFor(rows) {
    const returned = rows.filter((row) => row.returnedAt).length;
    const purchased = rows.filter((row) => row.purchasedAt).length;
    return {
      total: rows.length,
      returned,
      purchased,
      returnRate: percentage(returned, rows.length),
      conversion: percentage(purchased, rows.length),
      bonus: bonusFor(rows),
    };
  }

  function periodOptions(selected = dashboardPeriod) {
    return [
      ["today", "Hoje"],
      ["week", "Esta semana"],
      ["lastWeek", "Semana passada"],
      ["month", "Mês"],
      ["lastMonth", "Mês passado"],
      ["year", "Ano"],
      ["all", "Todo período"],
    ].map(([value, label]) => `<option value="${value}"${selected === value ? " selected" : ""}>${label}</option>`).join("");
  }

  function metricCards(rows, storeId = "") {
    const metrics = metricsFor(rows);
    const goal = storeId ? settingsFor(storeId).dailyGoal : null;
    const todayRows = rows.filter((row) => isInWindow(row.createdAt, periodWindow("today")));
    return `
      <section class="prospection-metrics" aria-label="Resumo das prospecções">
        ${metricCard("fa-bullseye", "Prospecções", metrics.total, periodWindow().label, "#16855f")}
        ${metricCard("fa-store", "Vieram à loja", metrics.returned, `${metrics.returnRate}% das prospecções`, "#2f80ed")}
        ${metricCard("fa-bag-shopping", "Compraram", metrics.purchased, `${metrics.conversion}% de conversão`, "#d48616")}
        ${metricCard("fa-chart-line", "Conversão", `${metrics.conversion}%`, "Compra sobre prospecções", "#7c5ce7")}
        ${metricCard("fa-gift", "Bonificação", formatCurrency(metrics.bonus), "Compras válidas no período", "#c43d59")}
        ${metricCard("fa-calendar-check", goal ? "Meta hoje" : "Atividade hoje", goal ? `${todayRows.length}/${goal}` : todayRows.length, goal ? `${percentage(todayRows.length, goal)}% da meta` : "Registros de hoje", "#168a91")}
      </section>`;
  }

  function metricCard(icon, label, value, helper, color) {
    return `<article class="prospection-metric" style="--metric-color:${color}">
      <i class="fa-solid ${icon}" aria-hidden="true"></i>
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
      <small>${escapeHtml(helper)}</small>
    </article>`;
  }

  function loadingMarkup() {
    return `<div class="prospection-loading-card" role="status">
      <span class="prospection-loading-icon"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i></span>
      <div><p class="eyebrow">Prospecções</p><h2>Sincronizando dados</h2><span>Aplicando seu escopo de acesso com segurança.</span></div>
    </div>`;
  }

  function renderFatalError(message) {
    root.innerHTML = `<div class="prospection-error-card" role="alert">
      <span class="prospection-loading-icon"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></span>
      <div><p class="eyebrow">Módulo indisponível</p><h2>Não foi possível carregar Prospecções</h2><span>${escapeHtml(message)}</span></div>
    </div>`;
  }

  function resolveEmbeddedAnalysisRoot(target) {
    if (target instanceof Element) return target;
    if (typeof target === "string") return document.querySelector(target);
    return null;
  }

  function embeddedAnalysisStore(embeddedBridge, requestedStoreId) {
    const profile = embeddedBridge?.profile || {};
    const role = normalize(profile.role);
    const storeRoles = ["store", "client", "cliente", "loja"];
    const agencyRoles = ["technician", "agency", "agencia", "tecnico"];
    const storeId = String(requestedStoreId || "");
    const storesInBridge = Array.isArray(embeddedBridge?.stores) ? embeddedBridge.stores : [];
    const store = storesInBridge.find((item) => String(item?.id || item?.store_id || "") === storeId) || null;
    if (!store) return { store: null, reason: "Cliente não encontrado neste escopo." };
    if (!["admin", ...storeRoles, ...agencyRoles].includes(role)) {
      return { store: null, reason: "Este perfil não tem permissão para analisar Prospecções." };
    }

    const profileStoreId = String(profile.storeId || profile.store_id || (storeRoles.includes(role) ? profile.id : "") || "");
    const profileId = String(profile.id || profile.user_id || profile.technicianId || profile.technician_id || "");
    const initialAgencyId = String(embeddedBridge?.initialAgencyId || "");
    if (storeRoles.includes(role) && storeId !== profileStoreId) {
      return { store: null, reason: "Esta conta não pode analisar dados de outro cliente." };
    }
    if (agencyRoles.includes(role) && !storeHasAgencyAccess(store, profileId)) {
      return { store: null, reason: "Este cliente não pertence à carteira desta agência." };
    }
    if (role === "admin" && initialAgencyId && !storeHasAgencyAccess(store, initialAgencyId)) {
      return { store: null, reason: "Este cliente não pertence à agência selecionada." };
    }
    if (embeddedBridge?.prospectionAccessGranted === false || store.prospectionEnabled === false || store.prospection_enabled === false) {
      return { store, reason: "Prospecções não está liberada para este cliente.", locked: true };
    }
    return { store, reason: "", locked: false };
  }

  function renderEmbeddedProspectionContent(state) {
    if (state.destroyed || !state.root.isConnected) return;
    state.root.removeAttribute("aria-busy");
    state.root.innerHTML = analysisExperienceMarkup(embeddedAnalysisContext(state));
  }

  function renderEmbeddedProspectionState(state, kind, message) {
    if (state.destroyed || !state.root.isConnected) return;
    state.root.removeAttribute("aria-busy");
    if (kind === "locked") {
      state.root.innerHTML = `<div class="prospection-empty"><i class="fa-solid fa-lock" aria-hidden="true"></i><strong>Prospecções não está liberada</strong><span>${escapeHtml(message)}</span></div>`;
      return;
    }
    state.root.innerHTML = `<div class="prospection-error-card" role="alert"><span class="prospection-loading-icon"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></span><div><p class="eyebrow">Análise indisponível</p><h2>Não foi possível carregar Prospecções</h2><span>${escapeHtml(message)}</span><button class="prospection-button is-secondary" type="button" data-embedded-prospection-retry><i class="fa-solid fa-rotate" aria-hidden="true"></i>Tentar novamente</button></div></div>`;
  }

  async function loadEmbeddedProspectionAnalysis(state) {
    const requestGeneration = ++state.generation;
    state.root.setAttribute("aria-busy", "true");
    state.root.innerHTML = loadingMarkup();
    try {
      const [prospectRows, configurationRows] = await Promise.all([
        state.bridge.rpc("lc_list_prospections"),
        state.bridge.rpc("lc_get_prospection_configuration"),
      ]);
      if (state.destroyed || requestGeneration !== state.generation || !state.root.isConnected) return;
      const configuration = normalizeRpcObject(configurationRows);
      state.prospects = (Array.isArray(prospectRows) ? prospectRows : [])
        .map(mapProspect)
        .filter((row) => row.storeId === state.storeId);
      state.settings = (configuration.settings || []).map(mapSettings).filter((row) => row.storeId === state.storeId);
      state.professionals = (configuration.professionals || []).map(mapProfessional).filter((row) => row.storeId === state.storeId);
      state.tags = (configuration.tags || []).map(mapTag).filter((row) => row.storeId === state.storeId);
      renderEmbeddedProspectionContent(state);
    } catch (error) {
      if (state.destroyed || requestGeneration !== state.generation) return;
      renderEmbeddedProspectionState(state, "error", readableError(error));
    }
  }

  function applyEmbeddedAnalysisFilters(state, form) {
    const data = new FormData(form);
    const startDate = String(data.get("startDate") || "");
    const endDate = String(data.get("endDate") || "");
    if (!validateAnalysisDateRange(startDate, endDate, state.bridge)) return;
    state.startDate = startDate;
    state.endDate = endDate;
    state.professionalId = String(data.get("professionalId") || "all");
    state.queryFilters = readAnalysisQueryFilters(data);
    state.period = "custom";
    state.calendarDate = new Date(`${startDate}T12:00:00`);
    state.recordFilters = null;
    renderEmbeddedProspectionContent(state);
  }

  function setEmbeddedAnalysisPeriod(state, period) {
    if (!["daily", "weekly", "monthly", "yearly"].includes(period)) return;
    state.period = period;
    Object.assign(state, analysisPresetRange(period, state.endDate || analysisDateKey()));
    state.calendarDate = analysisLocalDate(state.startDate);
    state.recordFilters = null;
    renderEmbeddedProspectionContent(state);
  }

  async function renderEmbeddedAnalysis({ root: target, bridge: embeddedBridge, storeId } = {}) {
    const mount = resolveEmbeddedAnalysisRoot(target);
    if (!mount) throw new Error("Área de análise embutida de Prospecções não encontrada.");
    destroyEmbeddedAnalysis(mount);
    if (!embeddedBridge || typeof embeddedBridge.rpc !== "function") {
      throw new Error("Integração RPC de Prospecções não configurada.");
    }

    const access = embeddedAnalysisStore(embeddedBridge, storeId);
    const today = analysisLocalDate(analysisDateKey());
    const state = {
      root: mount,
      bridge: embeddedBridge,
      storeId: String(storeId || ""),
      store: access.store,
      period: "monthly",
      startDate: formatDateInput(startOfMonth(today)),
      endDate: formatDateInput(today),
      professionalId: "all",
      queryFilters: createAnalysisQueryFilters(),
      filtersOpen: null,
      calendarDate: today,
      recordFilters: null,
      recordReturnFocus: null,
      prospects: [],
      settings: [],
      professionals: [],
      tags: [],
      generation: 0,
      destroyed: false,
      onClick: null,
      onInput: null,
      onChange: null,
      onSubmit: null,
      onKeydown: null,
      onToggle: null,
    };
    embeddedAnalysisStates.set(mount, state);
    mount.classList.add("prospection-embedded-analysis");
    state.onClick = (event) => {
      if (event.target.matches("[data-prospection-analysis-records-dialog]")) {
        closeAnalysisRecordsDialog(embeddedAnalysisContext(state));
        return;
      }
      const button = event.target.closest("[data-embedded-prospection-action]");
      const action = button?.dataset.embeddedProspectionAction || "";
      if (action === "set-analysis-period") setEmbeddedAnalysisPeriod(state, button.dataset.analysisPeriod || "monthly");
      else if (action === "select-analysis-professional") selectAnalysisProfessional(embeddedAnalysisContext(state), button.dataset.professionalId || "all");
      else if (action === "clear-analysis-filters") clearAnalysisFilters(embeddedAnalysisContext(state));
      else if (action === "calendar-prev" || action === "calendar-next") {
        moveAnalysisCalendar(embeddedAnalysisContext(state), action === "calendar-prev" ? -1 : 1);
      } else if (action === "apply-date-shortcut") {
        const range = shortcutRange(button.dataset.shortcutValue || "this-month");
        state.startDate = formatDateInput(range.start);
        state.endDate = formatDateInput(range.end);
        state.period = "custom";
        state.calendarDate = range.start;
        state.recordFilters = null;
        renderEmbeddedProspectionContent(state);
      } else if (action === "show-professional-records") {
        openAnalysisRecordsDialog(embeddedAnalysisContext(state), button.dataset.professionalId || "all");
      } else if (action === "export-analysis") exportAnalysis(embeddedAnalysisContext(state));
      else if (action === "export-analysis-records") exportAnalysis(embeddedAnalysisContext(state), state.recordFilters);
      else if (action === "close-analysis-records") closeAnalysisRecordsDialog(embeddedAnalysisContext(state));
      else if (action === "clear-analysis-record-filters") resetAnalysisRecordFilters(embeddedAnalysisContext(state));
      if (event.target.closest("[data-embedded-prospection-retry]")) loadEmbeddedProspectionAnalysis(state);
    };
    state.onInput = (event) => {
      if (event.target.matches('[data-analysis-record-filter][name="search"]')) updateAnalysisRecordFilter(embeddedAnalysisContext(state), event.target);
    };
    state.onChange = (event) => {
      if (event.target.matches("[data-analysis-record-filter]") && event.target.name !== "search") updateAnalysisRecordFilter(embeddedAnalysisContext(state), event.target);
    };
    state.onSubmit = (event) => {
      const form = event.target.closest("[data-embedded-prospection-analysis-filters]");
      if (!form) return;
      event.preventDefault();
      applyEmbeddedAnalysisFilters(state, form);
    };
    state.onKeydown = (event) => {
      if (event.key === "Escape" && mount.querySelector("[data-prospection-analysis-records-dialog]")) {
        closeAnalysisRecordsDialog(embeddedAnalysisContext(state));
      }
    };
    state.onToggle = (event) => {
      if (event.target.matches("[data-prospection-analysis-filter-panel]")) state.filtersOpen = event.target.open;
    };
    mount.addEventListener("click", state.onClick);
    mount.addEventListener("input", state.onInput);
    mount.addEventListener("change", state.onChange);
    mount.addEventListener("submit", state.onSubmit);
    mount.addEventListener("toggle", state.onToggle, true);
    document.addEventListener("keydown", state.onKeydown);

    if (!access.store || access.reason) {
      renderEmbeddedProspectionState(state, access.locked ? "locked" : "error", access.reason || "Cliente indisponível.");
      return { storeId: state.storeId, destroy: () => embeddedAnalysisStates.get(mount) === state && destroyEmbeddedAnalysis(mount) };
    }
    await loadEmbeddedProspectionAnalysis(state);
    return { storeId: state.storeId, destroy: () => embeddedAnalysisStates.get(mount) === state && destroyEmbeddedAnalysis(mount) };
  }

  function destroyEmbeddedAnalysis(target) {
    const mount = resolveEmbeddedAnalysisRoot(target);
    if (!mount) return false;
    const state = embeddedAnalysisStates.get(mount);
    if (state) {
      state.destroyed = true;
      state.generation += 1;
      if (state.onClick) mount.removeEventListener("click", state.onClick);
      if (state.onInput) mount.removeEventListener("input", state.onInput);
      if (state.onChange) mount.removeEventListener("change", state.onChange);
      if (state.onSubmit) mount.removeEventListener("submit", state.onSubmit);
      if (state.onToggle) mount.removeEventListener("toggle", state.onToggle, true);
      if (state.onKeydown) document.removeEventListener("keydown", state.onKeydown);
      embeddedAnalysisStates.delete(mount);
    }
    mount.classList.remove("prospection-embedded-analysis");
    mount.removeAttribute("aria-busy");
    mount.replaceChildren();
    if (!document.querySelector(".prospection-dialog-backdrop")) document.body.classList.remove("is-modal-open");
    return Boolean(state);
  }

  function isMissingWeeklyBonusSummaryRpc(error) {
    const message = String(error?.message || error || "");
    return error?.code === "PGRST202"
      || /lc_get_prospection_weekly_bonus_summary/i.test(message)
        && /does not exist|could not find the function|schema cache/i.test(message);
  }

  async function loadWeeklyBonusSummary() {
    try {
      const raw = await bridge.rpc("lc_get_prospection_weekly_bonus_summary", { p_store_id: null });
      weeklyBonusSummary = (Array.isArray(raw) ? raw : []).map(mapWeeklyBonusSummary);
      weeklyBonusSummaryAvailable = true;
    } catch (error) {
      if (!isMissingWeeklyBonusSummaryRpc(error)) throw error;
      weeklyBonusSummary = [];
      weeklyBonusSummaryAvailable = false;
    }
  }

  async function loadData() {
    const [prospectRows, configurationRows] = await Promise.all([
      bridge.rpc("lc_list_prospections"),
      bridge.rpc("lc_get_prospection_configuration"),
      loadWeeklyBonusSummary(),
    ]);
    prospects = (Array.isArray(prospectRows) ? prospectRows : []).map(mapProspect);
    const configuration = normalizeRpcObject(configurationRows);
    settings = (configuration.settings || []).map(mapSettings);
    professionals = (configuration.professionals || []).map(mapProfessional);
    tagCategories = (configuration.categories || []).map(mapTagCategory);
    tags = (configuration.tags || []).map(mapTag);
    configurationNeedsRefresh = false;
  }

  async function reload({ configuration = false } = {}) {
    if (configuration) {
      await loadData();
      return;
    }
    const [rows] = await Promise.all([
      bridge.rpc("lc_list_prospections"),
      loadWeeklyBonusSummary(),
    ]);
    prospects = (Array.isArray(rows) ? rows : []).map(mapProspect);
  }

  async function activate(nextBridge) {
    bridge = nextBridge;
    active = true;
    loading = true;
    upgradePreview = bridge.profile.role === "store" && bridge.prospectionAccessGranted === false;
    selectedAgencyId = bridge.profile.role === "admin" ? bridge.initialAgencyId || "" : "";
    selectedStoreId = bridge.profile.role === "store" ? bridge.profile.storeId : bridge.initialStoreId || "";
    editingId = "";
    listPeriod = "today";
    listStartDate = "";
    listEndDate = "";
    listSearch = "";
    listStatus = "all";
    listProbability = "all";
    listProfessional = "all";
    listTag = "all";
    listContact = "all";
    listSort = "recent";
    filtersOpen = false;
    listMode = "records";
    attendanceListRequest += 1;
    attendanceListState = createAttendanceListState(selectedStoreId);
    prospectPrefill = null;
    calendarDate = new Date();
    analysisStoreId = "";
    analysisStartDate = "";
    analysisEndDate = "";
    analysisPeriod = "monthly";
    analysisProfessionalId = "all";
    analysisQueryFilters = createAnalysisQueryFilters();
    analysisFiltersOpen = null;
    bonusStoreId = "";
    bonusStartDate = "";
    bonusEndDate = "";
    bonusProfessionalId = "all";
    weeklyBonusSummary = [];
    weeklyBonusSummaryAvailable = true;
    bonusPurchases = [];
    bonusRequest += 1;
    initializeInsightDates();
    pendingPurchaseId = "";
    root.innerHTML = loadingMarkup();
    if (upgradePreview) {
      try {
        const archivedRows = await bridge.rpc("lc_export_prospections", { p_store_id: bridge.profile.storeId });
        archiveProspects = (Array.isArray(archivedRows) ? archivedRows : []).map(mapProspect);
      } catch (error) {
        archiveProspects = [];
        if (!/does not exist|could not find the function/i.test(String(error?.message || error))) throw error;
      }
      prospects = [...archiveProspects];
      settings = [];
      professionals = [];
      tagCategories = [];
      tags = [];
    } else {
      await loadData();
    }
    loading = false;
    if (!active) return;
    if (selectedStoreId && (!storeById(selectedStoreId) || !isLicensedStore(selectedStoreId))) selectedStoreId = "";
    render();
  }

  function deactivate() {
    active = false;
    upgradePreview = false;
    archiveProspects = [];
    weeklyBonusSummary = [];
    weeklyBonusSummaryAvailable = true;
    bonusPurchases = [];
    attendanceListRequest += 1;
    attendanceListState = null;
    prospectPrefill = null;
    stopWorkspaceSizing();
    forceCloseDialogs();
  }

  async function refreshContext(nextContext = {}) {
    if (!bridge) return;
    bridge = { ...bridge, ...nextContext };
    if (!active || upgradePreview) return;
    if (!canUseAttendanceOpportunities()) {
      listMode = "records";
      attendanceListRequest += 1;
      if (attendanceListState) attendanceListState.loading = false;
    }
    const keepConfigurationOpen = Boolean(configurationSession && root.querySelector("[data-prospection-configuration-dialog]"));
    await loadData();
    if (selectedStoreId && !isLicensedStore(selectedStoreId)) selectedStoreId = "";
    render();
    if (keepConfigurationOpen) renderConfigurationDialog({ preserveSession: true });
  }

  function render() {
    if (!active || loading) return;
    stopWorkspaceSizing();
    if (upgradePreview) {
      bridge.setOperationMode?.(false);
      renderUpgradeExperience();
      return;
    }
    if (listMode === "attendances" && !canUseAttendanceOpportunities()) listMode = "records";
    const isOperation = bridge.profile.role === "store" || Boolean(selectedStoreId);
    bridge.setOperationMode?.(isOperation);
    if (isOperation) renderStoreWorkspace();
    else renderManagementDashboard();
  }

  function renderUpgradeExperience() {
    const store = storeById(bridge.profile.storeId) || { id: bridge.profile.storeId, name: bridge.profile.storeName || "Sua empresa" };
    const agencyName = store.technicianName || "sua agência";
    root.innerHTML = `<section class="prospection-upgrade-shell" aria-labelledby="prospection-upgrade-title">
      <div class="prospection-upgrade-glow is-one"></div><div class="prospection-upgrade-glow is-two"></div>
      <div class="prospection-upgrade-hero">
        <span class="prospection-upgrade-icon"><i class="fa-solid fa-phone-volume" aria-hidden="true"></i><b><i class="fa-solid fa-arrow-trend-up"></i></b></span>
        <p class="eyebrow">Recurso premium</p>
        <h2 id="prospection-upgrade-title">Transforme contatos que seriam perdidos em novas oportunidades.</h2>
        <p>Prospecções ajuda sua empresa a controlar abordagens, acompanhar retornos e incentivar cada funcionário a trazer mais clientes para a loja.</p>
        <div class="prospection-upgrade-actions">
          ${archiveProspects.length ? `<button class="prospection-button is-archive" type="button" data-prospection-action="export-archive"><i class="fa-solid fa-file-arrow-down"></i>Baixar meus dados (${archiveProspects.length})</button>` : ""}
          <button class="prospection-button is-secondary" type="button" data-prospection-action="open-leads" data-store-id="${escapeHtml(store.id || "")}"><i class="fa-solid fa-arrow-left"></i>Voltar para Leads</button>
        </div>
        <small>Peça a liberação para <strong>${escapeHtml(agencyName)}</strong>. ${archiveProspects.length ? `Seus ${archiveProspects.length} registros ainda podem ser exportados, mas não editados.` : "A operação permanece bloqueada enquanto o recurso não estiver ativo."}</small>
        ${archiveProspects.length ? `<div class="prospection-archive-notice"><i class="fa-solid fa-clock-rotate-left"></i><span>O histórico é mantido por até dois anos desde a criação de cada registro. Exporte agora se precisar conservar uma cópia permanente.</span></div>` : ""}
      </div>
      <div class="prospection-upgrade-features" aria-label="Benefícios de Prospecções">
        <article><i class="fa-solid fa-user-group"></i><div><strong>Desempenho individual</strong><span>Veja quantas prospecções, retornos e compras cada funcionário gerou.</span></div></article>
        <article><i class="fa-solid fa-gift"></i><div><strong>Metas e bonificações</strong><span>Crie incentivo real para a equipe recuperar oportunidades esquecidas.</span></div></article>
        <article><i class="fa-solid fa-chart-line"></i><div><strong>Faturamento rastreável</strong><span>Acompanhe conversão, valores, OS e resultado por período.</span></div></article>
        <article><i class="fa-solid fa-rotate"></i><div><strong>Clientes recuperados</strong><span>Organize retornos e mantenha cada contato no radar até a decisão.</span></div></article>
      </div>
    </section>`;
  }

  function heroMarkup({ eyebrow, title, subtitle, backAction = "", actions = "" }) {
    return `<section class="prospection-hero">
      <span class="prospection-hero-icon"><i class="fa-solid fa-bullseye" aria-hidden="true"></i></span>
      <div class="prospection-hero-copy">
        <p class="eyebrow">${escapeHtml(eyebrow)}</p>
        <h2>${escapeHtml(title)}</h2>
        <span>${escapeHtml(subtitle)}</span>
      </div>
      <div class="prospection-hero-actions">
        ${backAction ? `<button class="prospection-button is-secondary" type="button" data-prospection-action="${backAction}"><i class="fa-solid fa-arrow-left"></i> Voltar</button>` : ""}
        ${actions}
      </div>
    </section>`;
  }

  function periodField() {
    return `<label class="prospection-period-field">Período<select data-prospection-period>${periodOptions()}</select></label>`;
  }

  function accountVisual(avatarUrl, name, icon = "fa-store", backgroundColor = "#ffffff") {
    return `<span class="prospection-account-icon${avatarUrl ? " has-image" : ""}" style="--logo-background:${escapeHtml(backgroundColor)}" aria-hidden="true">
      ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="" />` : `<i class="fa-solid ${icon}"></i>`}
    </span>`;
  }

  function periodOverviewMarkup(storeIds) {
    const definitions = [
      ["today", "Hoje"],
      ["week", "Esta semana"],
      ["month", "Este mês"],
      ["year", "Este ano"],
    ];
    return `<section class="prospection-overview-grid" aria-label="Resumo por período">
      ${definitions.map(([period, label]) => {
        const periodRows = prospectsFor(storeIds, period);
        const metric = metricsFor(periodRows);
        return `<article class="prospection-overview-card">
          <span>${metric.total}</span>
          <small>Prospecções · ${label}</small>
          <strong>${metric.returned} vieram <i></i> ${metric.purchased} compraram</strong>
        </article>`;
      }).join("")}
    </section>`;
  }

  function bonusPaymentWeekdayLabel(value) {
    return BONUS_PAYMENT_WEEKDAYS.find(([weekday]) => weekday === Number(value))?.[1] || "Segunda-feira";
  }

  function bonusPaymentWeekdayOptions(selectedValue = DEFAULT_SETTINGS.bonusPaymentWeekday) {
    const selected = Number(selectedValue);
    return BONUS_PAYMENT_WEEKDAYS
      .map(([weekday, label]) => `<option value="${weekday}"${selected === weekday ? " selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
  }

  function weeklyBonusPreviewMarkup(storeIds) {
    const allowed = new Set(Array.isArray(storeIds) ? storeIds : [storeIds]);
    const rows = weeklyBonusSummary.filter((row) => allowed.has(row.storeId));
    const purchaseCount = rows.reduce((sum, row) => sum + row.purchaseCount, 0);
    const eligiblePurchaseCount = rows.reduce((sum, row) => sum + row.eligiblePurchaseCount, 0);
    const total = rows.reduce((sum, row) => sum + row.totalBonus, 0);
    const fallbackStart = formatDateInput(startOfWeek(new Date()));
    const fallbackEnd = formatDateInput(new Date());
    const weekStarts = rows.map((row) => row.weekStart).filter(Boolean).sort();
    const weekEnds = rows.map((row) => row.weekEnd).filter(Boolean).sort();
    const weekStart = weekStarts[0] || fallbackStart;
    const weekEnd = weekEnds[weekEnds.length - 1] || fallbackEnd;
    const paymentDates = [...new Set(rows.map((row) => row.paymentDate).filter(Boolean))].sort();
    const paymentWeekdays = [...new Set(rows.map((row) => row.bonusPaymentWeekday).filter(Boolean))];
    const periodLabel = `${formatInputDateDisplay(weekStart)} a ${formatInputDateDisplay(weekEnd)}`;
    const paymentLabel = paymentDates.length
      ? formatInputDateDisplay(paymentDates[0])
      : weeklyBonusSummaryAvailable
        ? "Após o fechamento"
        : "Atualização pendente";
    const paymentHelper = !weeklyBonusSummaryAvailable
      ? "Atualização necessária"
      : paymentDates.length > 1
        ? `${paymentDates.length} datas conforme cada cliente`
        : paymentWeekdays.length === 1
          ? `${bonusPaymentWeekdayLabel(paymentWeekdays[0])} da semana seguinte`
          : "Conforme a regra de cada cliente";
    const availabilityCopy = weeklyBonusSummaryAvailable
      ? `Período semanal contínuo, inclusive quando atravessa dois meses · ${periodLabel}`
      : "O resumo agregado será exibido após a atualização segura do banco.";
    return `<section class="prospection-weekly-bonus${weeklyBonusSummaryAvailable ? "" : " is-unavailable"}" aria-labelledby="weekly-bonus-title">
      <div class="prospection-weekly-bonus-summary">
        <span class="prospection-weekly-bonus-icon"><i class="fa-solid fa-gift" aria-hidden="true"></i></span>
        <div class="prospection-weekly-bonus-copy"><p class="eyebrow">Fechamento semanal</p><h3 id="weekly-bonus-title">Bonificações da semana</h3><span>${escapeHtml(availabilityCopy)}</span></div>
        <div class="prospection-weekly-bonus-total"><small>Total a bonificar</small><strong>${weeklyBonusSummaryAvailable ? formatCurrency(total) : "—"}</strong><span>${weeklyBonusSummaryAvailable ? `${eligiblePurchaseCount} compra${eligiblePurchaseCount === 1 ? "" : "s"} elegível${eligiblePurchaseCount === 1 ? "" : "eis"}` : "Resumo indisponível"}</span></div>
        <button class="prospection-button" type="button" data-prospection-action="open-bonus"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>Ver fechamento</button>
      </div>
      <div class="prospection-weekly-bonus-facts" aria-label="Resumo do fechamento semanal">
        <span><i class="fa-regular fa-calendar" aria-hidden="true"></i><small>Período</small><strong>${escapeHtml(periodLabel)}</strong></span>
        <span><i class="fa-solid fa-bag-shopping" aria-hidden="true"></i><small>Compras rastreadas</small><strong>${weeklyBonusSummaryAvailable ? purchaseCount : "—"}</strong></span>
        <span><i class="fa-regular fa-credit-card" aria-hidden="true"></i><small>Próximo pagamento</small><strong>${escapeHtml(paymentLabel)}</strong><em>${escapeHtml(paymentHelper)}</em></span>
      </div>
    </section>`;
  }

  function renderManagementDashboard() {
    const storesInScope = scopedStores();
    const isAdmin = bridge.profile.role === "admin";
    const agency = selectedAgencyId
      ? (bridge.agencies || []).find((item) => item.id === selectedAgencyId)
      : bridge.profile.role === "technician"
        ? (bridge.agencies || []).find((item) => item.id === bridge.profile.id) || bridge.profile
        : null;
    const storeIds = storesInScope.map((store) => store.id);
    const rows = prospectsFor(storeIds);
    const identityName = agency ? agency.fullName || agency.username : "Visão geral das agências";
    const licensedCount = storesInScope.filter((store) => store.prospectionEnabled !== false).length;
    const identitySubtitle = agency ? `${licensedCount} de ${storesInScope.length} clientes com Prospecções` : "Desempenho comercial da rede";
    root.innerHTML = `<section class="prospection-management-shell" aria-labelledby="prospection-admin-title">
      <header class="prospection-section-header prospection-management-header">
        <div class="prospection-section-heading">
          ${accountVisual(agency?.avatarUrl || "", identityName, agency ? "fa-building" : "fa-chart-pie", "#ffffff")}
          <div><p class="eyebrow">${isAdmin && !agency ? "Administração" : "Agência"}</p><h2 id="prospection-admin-title">${escapeHtml(identityName)}</h2><span>${escapeHtml(identitySubtitle)}</span></div>
        </div>
        <div class="prospection-section-actions">
          ${agency && isAdmin ? `<button class="prospection-button is-secondary" type="button" data-prospection-action="clear-agency"><i class="fa-solid fa-arrow-left"></i>Voltar</button>` : ""}
          ${periodField()}
          <button class="prospection-button is-secondary" type="button" data-prospection-action="open-analysis"><i class="fa-solid fa-chart-line"></i>Analisar cliente</button>
          <button class="prospection-button is-secondary" type="button" data-prospection-action="open-bonus"><i class="fa-solid fa-gift"></i>Bonificações</button>
          <button class="prospection-button" type="button" data-prospection-action="open-configuration"><i class="fa-solid fa-sliders"></i>Configurar clientes</button>
        </div>
      </header>
      ${metricCards(rows)}
      ${weeklyBonusPreviewMarkup(storesInScope.filter((store) => store.prospectionEnabled !== false).map((store) => store.id))}
      <div class="prospection-dashboard-layout">
        <article class="prospection-panel"><div class="prospection-panel-heading"><div><p class="eyebrow">Carteira</p><h3>${isAdmin && !agency ? "Agências" : "Clientes atendidos"}</h3><span>Logos, resultados e acesso rápido por conta.</span></div></div><div class="prospection-card-list">${renderManagementCards(storesInScope, isAdmin && !agency)}</div></article>
        <aside class="prospection-management-aside"><article class="prospection-panel"><div class="prospection-panel-heading"><div><p class="eyebrow">Evolução</p><h3>Ritmo de prospecção</h3><span>${escapeHtml(periodWindow().label)}</span></div></div>${chartMarkup(rows)}</article><article class="prospection-panel"><div class="prospection-panel-heading"><div><p class="eyebrow">Destaques</p><h3>Ranking da carteira</h3><span>Conversão por cliente licenciado.</span></div></div>${rankingMarkup(storesInScope.filter((store) => store.prospectionEnabled !== false))}</article></aside>
      </div>
    </section>`;
  }

  function renderManagementCards(storesInScope, groupAgencies) {
    if (groupAgencies) {
      const agencies = (bridge.agencies || []).filter((agency) => agency.isActive !== false);
      if (!agencies.length) return emptyMarkup("Nenhuma agência cadastrada", "Crie a primeira agência no módulo Leads para começar.");
      return agencies.map((agency, index) => {
        const agencyStores = (bridge.stores || []).filter((store) => storeHasAgencyAccess(store, agency.id));
        const licensedAgencyStores = agencyStores.filter((store) => store.prospectionEnabled !== false);
        const rows = prospectsFor(licensedAgencyStores.map((store) => store.id));
        const metrics = metricsFor(rows);
        return accountCard({ id: agency.id, name: agency.fullName || agency.username, subtitle: `${licensedAgencyStores.length} de ${agencyStores.length} clientes com Prospecções`, avatarUrl: agency.avatarUrl || "", icon: "fa-building", color: STORE_COLORS[index % STORE_COLORS.length], metrics, goalText: `${metrics.returnRate}% retornaram · ${metrics.conversion}% converteram`, progress: metrics.conversion, action: "select-agency", actionLabel: "Ver agência" });
      }).join("");
    }

    if (!storesInScope.length) return emptyMarkup("Nenhum cliente neste escopo", "Cadastre clientes no módulo Leads para acompanhar Prospecções.");
    return storesInScope.map((store, index) => {
      const rows = prospectsFor(store.id);
      const metrics = metricsFor(rows);
      const config = settingsFor(store.id);
      const todayCount = prospectsFor(store.id, "today").length;
      return accountCard({ id: store.id, name: store.name, subtitle: store.username || "Cliente", avatarUrl: store.avatarUrl || "", logoBackground: config.logoBackgroundColor, color: config.accentColor || STORE_COLORS[index % STORE_COLORS.length], metrics, goalText: `${todayCount}/${config.dailyGoal} da meta diária`, progress: percentage(todayCount, config.dailyGoal), action: "select-store", actionLabel: "Acessar", secondaryAction: "open-store-analysis", bonusAction: "open-store-bonus", configurationAction: "open-configuration", locked: store.prospectionEnabled === false });
    }).join("");
  }

  function accountCard({ id, name, subtitle, icon, avatarUrl = "", logoBackground = "#ffffff", color, metrics, goalText, progress, action, actionLabel, secondaryAction = "", bonusAction = "", configurationAction = "", locked = false }) {
    return `<article class="prospection-account-card${locked ? " is-locked" : ""}" style="--account-color:${color}">
      <div class="prospection-account-card-header">
        <div class="prospection-account-identity">${accountVisual(avatarUrl, name, icon, logoBackground)}<div><strong>${escapeHtml(name)}</strong><span>${escapeHtml(subtitle)}</span></div></div>
        <div class="prospection-access-badges">${locked ? `<span class="prospection-chip is-locked">Prospecção bloqueada</span>` : `<span class="prospection-chip is-prospec"><i class="fa-solid fa-phone"></i>PROSPEC</span><span class="prospection-chip is-purchased">${formatCurrency(metrics.bonus)}</span>`}</div>
      </div>
      <div class="prospection-account-stats">
        ${accountStat(metrics.total, "prospecções")}${accountStat(metrics.returned, "vieram")}${accountStat(metrics.purchased, "compraram")}${accountStat(`${metrics.conversion}%`, "conversão")}
      </div>
      <div class="prospection-progress"><div class="prospection-progress-copy"><span>${escapeHtml(goalText)}</span><strong>${Math.min(100, progress)}%</strong></div><div class="prospection-progress-track"><i style="--progress:${Math.min(100, progress)}%"></i></div></div>
      <div class="prospection-account-actions">
        ${locked ? `<button class="prospection-button is-secondary" type="button" data-prospection-action="manage-access" data-store-id="${escapeHtml(id)}"><i class="fa-solid fa-key"></i>Gerenciar acesso</button>` : `
          ${secondaryAction ? `<button class="prospection-button is-quiet" type="button" data-prospection-action="${secondaryAction}" data-store-id="${escapeHtml(id)}">Análise</button>` : ""}
          ${bonusAction ? `<button class="prospection-button is-quiet" type="button" data-prospection-action="${bonusAction}" data-store-id="${escapeHtml(id)}">Bonificação</button>` : ""}
          ${configurationAction ? `<button class="prospection-button is-quiet" type="button" data-prospection-action="${configurationAction}" data-store-id="${escapeHtml(id)}"><i class="fa-solid fa-sliders"></i>Campos</button>` : ""}
          <button class="prospection-button" type="button" data-prospection-action="${action}" data-account-id="${escapeHtml(id)}">${escapeHtml(actionLabel)}</button>`}
      </div>
    </article>`;
  }

  const accountStat = (value, label) => `<span class="prospection-account-stat"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></span>`;

  function rankingMarkup(storesInScope) {
    const rows = storesInScope.map((store) => {
      const metrics = metricsFor(prospectsFor(store.id));
      return { name: store.name, subtitle: `${metrics.total} prospecções`, purchased: metrics.purchased, conversion: metrics.conversion };
    }).sort((a, b) => b.purchased - a.purchased || b.conversion - a.conversion || a.name.localeCompare(b.name, "pt-BR"));
    if (!rows.length) return emptyMarkup("Ranking ainda vazio", "Os resultados aparecerão após os primeiros registros.");
    return `<div class="prospection-ranking">${rows.map((row, index) => `<div class="prospection-ranking-row"><span class="prospection-ranking-position">${index + 1}</span><div class="prospection-ranking-name"><strong>${escapeHtml(row.name)}</strong><span>${escapeHtml(row.subtitle)}</span></div><div class="prospection-ranking-value"><strong>${row.purchased}</strong><span>${row.conversion}% conversão</span></div></div>`).join("")}</div>`;
  }

  function trendBuckets(rows) {
    const window = periodWindow();
    const now = new Date();
    let count = 14;
    let start = addDays(startOfDay(now), -(count - 1));
    if (dashboardPeriod === "week") { count = 7; start = startOfWeek(now); }
    if (dashboardPeriod === "lastWeek") { count = 7; start = addDays(startOfWeek(now), -7); }
    if (dashboardPeriod === "today") { count = 12; start = new Date(startOfDay(now)); }
    if (dashboardPeriod === "month") { count = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(); start = startOfMonth(now); }
    if (dashboardPeriod === "lastMonth") {
      start = addMonths(startOfMonth(now), -1);
      count = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
    }
    if (dashboardPeriod === "year") { count = 12; start = new Date(now.getFullYear(), 0, 1); }
    if (dashboardPeriod === "all") { count = 12; start = addMonths(startOfMonth(now), -11); }
    return Array.from({ length: count }, (_, index) => {
      const bucketStart = dashboardPeriod === "year" || dashboardPeriod === "all" ? addMonths(start, index) : dashboardPeriod === "today" ? new Date(start.getTime() + index * 2 * 3600000) : addDays(start, index);
      const bucketEnd = dashboardPeriod === "year" || dashboardPeriod === "all" ? addMonths(bucketStart, 1) : dashboardPeriod === "today" ? new Date(bucketStart.getTime() + 2 * 3600000) : addDays(bucketStart, 1);
      const label = dashboardPeriod === "year" || dashboardPeriod === "all"
        ? new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(bucketStart).replace(".", "")
        : dashboardPeriod === "today" ? `${String(bucketStart.getHours()).padStart(2, "0")}h` : String(bucketStart.getDate());
      return { label, value: rows.filter((row) => isInWindow(row.createdAt, { start: bucketStart, end: bucketEnd })).length };
    });
  }

  function chartMarkup(rows) {
    const buckets = trendBuckets(rows);
    const max = Math.max(1, ...buckets.map((bucket) => bucket.value));
    return `<div class="prospection-mini-chart" style="--chart-columns:${buckets.length}">${buckets.map((bucket) => `<div class="prospection-chart-column" title="${bucket.value} prospecções"><div class="prospection-chart-bar-wrap"><i class="prospection-chart-bar" style="--height:${Math.max(3, (bucket.value / max) * 100)}%"></i></div><span>${escapeHtml(bucket.label)}</span></div>`).join("")}</div>`;
  }

  function emptyMarkup(title, subtitle) {
    return `<div class="prospection-empty"><i class="fa-solid fa-bullseye"></i><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subtitle)}</span></div>`;
  }

  function renderStoreWorkspace() {
    const storeId = bridge.profile.role === "store" ? bridge.profile.storeId : selectedStoreId;
    const store = storeById(storeId) || { id: storeId, name: bridge.profile.storeName || "Cliente", username: bridge.profile.username };
    selectedStoreId = store.id;
    ensureAttendanceListState(store.id);
    root.innerHTML = `${operationContextMarkup(store)}
      ${weeklyBonusPreviewMarkup([store.id])}
      <section id="operationWorkspace" class="workspace">
        ${prospectFormMarkup(store.id)}
        ${prospectListPanelMarkup(store.id)}
      </section>`;
    initializeWorkspaceSizing();
  }

  function stopWorkspaceSizing() {
    if (workspaceResizeObserver) {
      workspaceResizeObserver.disconnect();
      workspaceResizeObserver = null;
    }
    if (workspaceResizeFrame) {
      cancelAnimationFrame(workspaceResizeFrame);
      workspaceResizeFrame = 0;
    }
  }

  function scheduleWorkspaceSizing() {
    if (!active) return;
    if (workspaceResizeFrame) cancelAnimationFrame(workspaceResizeFrame);
    workspaceResizeFrame = requestAnimationFrame(syncWorkspacePanelHeight);
  }

  function syncWorkspacePanelHeight() {
    workspaceResizeFrame = 0;
    const workspace = root.querySelector("#operationWorkspace");
    const formPanel = workspace?.querySelector(":scope > .form-panel");
    const listPanel = workspace?.querySelector(":scope > .list-panel");
    if (!workspace || !formPanel || !listPanel) return;

    listPanel.style.removeProperty("height");
    if (!window.matchMedia("(min-width: 721px)").matches) return;

    const formHeight = Math.ceil(formPanel.getBoundingClientRect().height);
    if (formHeight > 0) listPanel.style.height = `${formHeight}px`;
  }

  function initializeWorkspaceSizing() {
    const formPanel = root.querySelector("#operationWorkspace > .form-panel");
    if (!formPanel) return;
    if (typeof ResizeObserver === "function") {
      workspaceResizeObserver = new ResizeObserver(scheduleWorkspaceSizing);
      workspaceResizeObserver.observe(formPanel);
    }
    scheduleWorkspaceSizing();
  }

  function operationContextMarkup(store) {
    const config = settingsFor(store.id);
    const isManager = ["admin", "technician"].includes(bridge.profile.role);
    const metrics = metricsFor(prospectsFor(store.id, "week"));
    return `<section class="prospection-operation-context" style="--account-color:${escapeHtml(config.accentColor)}">
      <div class="prospection-account-identity">
        ${accountVisual(store.avatarUrl || "", store.name, "fa-store", config.logoBackgroundColor)}
        <div><small>Operação do cliente</small><strong>${escapeHtml(store.name)}</strong><span>${metrics.total} prospecções nesta semana · ${metrics.conversion}% de conversão</span></div>
      </div>
      <div class="prospection-operation-actions">
        <button class="analysis-button" type="button" data-prospection-action="open-analysis"><i class="fa-solid fa-chart-line"></i><span>Análise</span></button>
        <button class="secondary-button" type="button" data-prospection-action="open-bonus"><i class="fa-solid fa-gift"></i><span>Bonificações</span></button>
        ${isManager ? `<button class="secondary-button" type="button" data-prospection-action="open-configuration" data-store-id="${escapeHtml(store.id)}"><i class="fa-solid fa-sliders"></i><span>Configurar</span></button><button class="secondary-button" type="button" data-prospection-action="back-dashboard"><i class="fa-solid fa-arrow-left"></i><span>Voltar</span></button>` : ""}
      </div>
    </section>`;
  }

  function prospectFormMarkup(storeId) {
    const editing = prospects.find((row) => row.id === editingId && row.storeId === storeId) || null;
    const draft = editing || prospectPrefill || null;
    const isAttendancePrefill = Boolean(!editing && prospectPrefill);
    const storeProfessionals = professionalsFor(storeId);
    const originalProfessional = prospectProfessionalChoice(storeId, editing?.professionalId || "", editing);
    const historicalProfessional = originalProfessional && !originalProfessional.active ? originalProfessional : null;
    const availableProfessionals = historicalProfessional ? [...storeProfessionals, historicalProfessional] : storeProfessionals;
    return `<aside class="panel form-panel" aria-labelledby="form-title">
      <div class="panel-header">
        <div><p class="eyebrow">${editing ? "Atualização" : isAttendancePrefill ? "Atendimento selecionado" : "Novo contato"}</p><h2 id="form-title">${editing ? "Editar prospecção" : isAttendancePrefill ? "Revisar e prospectar" : "Registrar prospecção"}</h2></div>
        <button class="icon-button" type="button" data-prospection-action="clear-form" title="Limpar formulário" aria-label="Limpar formulário">&#8634;</button>
      </div>
      <form id="prospectForm" autocomplete="off">
        <input type="hidden" name="prospectId" value="${escapeHtml(editing?.id || "")}" />
        <label>Nome<input name="name" type="text" maxlength="160" value="${escapeHtml(draft?.name || "")}" placeholder="Joao da Silva" required /></label>
        <label>Telefone<input name="phone" type="tel" inputmode="tel" value="${escapeHtml(draft?.phone || "")}" placeholder="(19)000000000" /></label>
        <label>CPF<input name="cpf" type="text" inputmode="numeric" value="${escapeHtml(draft?.cpf || "")}" placeholder="123.456.789-00" /></label>
        <label>Anotações<textarea name="notes" rows="5" maxlength="2000" placeholder="Interessada em óculos de grau, voltar com receita.">${escapeHtml(draft?.notes || "")}</textarea></label>
        <section class="professional-picker" data-prospection-professional-picker role="radiogroup" aria-required="true" aria-labelledby="professional-picker-title" aria-describedby="prospectionProfessionalHelp prospectionProfessionalMessage" tabindex="-1">
          <div class="professional-picker-header"><span id="professional-picker-title">Profissional responsável</span><small>Obrigatório</small></div>
          <div class="professional-options">${availableProfessionals.length ? availableProfessionals.map((professional) => `<label class="professional-option"><input type="radio" name="professionalId" value="${escapeHtml(professional.id)}"${draft?.professionalId === professional.id ? " checked" : ""} required aria-describedby="prospectionProfessionalHelp prospectionProfessionalMessage" /><span>${escapeHtml(professional.name)}${professional.active ? "" : " (arquivado)"}</span></label>`).join("") : `<span class="professional-empty">Nenhum profissional ativo cadastrado nesta loja.</span>`}</div>
          <p class="prospection-professional-help" id="prospectionProfessionalHelp">${historicalProfessional ? "Você pode manter o responsável histórico arquivado ou selecionar um profissional ativo desta loja." : availableProfessionals.length ? "Selecione quem realizou esta prospecção." : "Cadastre ou ative um profissional nas configurações da loja para registrar prospecções."}</p>
          <p class="prospection-professional-error" id="prospectionProfessionalMessage" role="alert" aria-live="polite"></p>
        </section>
        ${tagCategoryPickerMarkup(storeId, draft)}
        <fieldset class="status-picker">
          <legend>Probabilidade</legend>
          ${Object.entries(PROBABILITIES).map(([key, item]) => `<label class="status-option"><input type="radio" name="probability" value="${key}"${(draft?.probability || "blue") === key ? " checked" : ""} /><span class="swatch swatch-${key}"></span><span>${item.label}</span></label>`).join("")}
        </fieldset>
        <p id="prospectionFormMessage" class="form-error" role="alert"></p>
        <button class="primary-button" type="submit"><span>${editing ? "Salvar alterações" : isAttendancePrefill ? "Registrar esta prospecção" : "Registrar prospecção"}</span></button>
      </form>
    </aside>`;
  }

  function tagCategoryPickerMarkup(storeId, editing) {
    const storeCategories = categoriesFor(storeId);
    return `<section class="tag-editor" aria-label="Categorias da prospecção">
      ${storeCategories.length ? storeCategories.map((category) => {
        const categoryTags = tagsFor(storeId).filter((tag) => tag.categoryId === category.id);
        return `<div class="tag-category-group"><small>${escapeHtml(category.name)}</small><div class="tag-options">${categoryTags.length ? categoryTags.map((tag) => `<label class="tag-option"><input type="checkbox" name="tags" value="${escapeHtml(tag.label)}"${editing?.tagValues.includes(tag.label) ? " checked" : ""} /><span>${escapeHtml(tag.label)}</span></label>`).join("") : `<span class="professional-empty">Nenhuma etiqueta</span>`}</div></div>`;
      }).join("") : `<span class="professional-empty">Nenhuma categoria configurada pela Agência.</span>`}
    </section>`;
  }

  function prospectionListFilterCount() {
    return Number(listPeriod !== "today")
      + Number(listStatus !== "all")
      + Number(listProbability !== "all")
      + Number(listProfessional !== "all")
      + Number(listTag !== "all")
      + Number(listContact !== "all")
      + Number(listSort !== "recent");
  }

  function prospectionFilterFieldMarkup({ label, icon, attribute, value, options }) {
    return `<label class="prospection-filter-field"><span><i class="fa-solid ${icon}" aria-hidden="true"></i>${escapeHtml(label)}</span><select ${attribute}>${options.map(([optionValue, optionLabel]) => `<option value="${escapeHtml(optionValue)}"${value === optionValue ? " selected" : ""}>${escapeHtml(optionLabel)}</option>`).join("")}</select></label>`;
  }

  function prospectionAdvancedFiltersMarkup(storeId, filterCount) {
    const professionalNames = Array.from(new Set([
      ...professionalsFor(storeId, true).map((professional) => professional.name),
      ...prospectsFor(storeId, "all").map((row) => row.professionalName).filter(Boolean),
    ])).sort((a, b) => a.localeCompare(b, "pt-BR"));
    const tagNames = Array.from(new Set([
      ...tagsFor(storeId).map((tag) => tag.label),
      ...prospectsFor(storeId, "all").flatMap((row) => row.tagValues),
    ])).filter(Boolean).sort((a, b) => a.localeCompare(b, "pt-BR"));
    return `<div class="filters-panel prospection-advanced-filters"${filtersOpen ? "" : " hidden"}>
      <header class="prospection-filter-header">
        <span><i class="fa-solid fa-sliders" aria-hidden="true"></i></span>
        <div><strong>Refinar busca</strong><small>Combine os filtros para encontrar exatamente quem precisa de atenção.</small></div>
        <button type="button" data-prospection-action="clear-list-filters"${filterCount ? "" : " disabled"}><i class="fa-solid fa-rotate-left" aria-hidden="true"></i>Limpar</button>
      </header>
      <div class="prospection-filter-grid">
        ${prospectionFilterFieldMarkup({ label: "Período", icon: "fa-calendar-days", attribute: "data-prospection-period", value: listPeriod, options: [["today", "Hoje"], ["week", "Esta semana"], ["lastWeek", "Semana passada"], ["month", "Este mês"], ["lastMonth", "Mês passado"], ["year", "Este ano"], ["all", "Todo o histórico"], ["custom", "Escolher período"]] })}
        ${listPeriod === "custom" ? `<label class="prospection-filter-field"><span><i class="fa-solid fa-calendar-day" aria-hidden="true"></i>Data inicial</span><input data-prospection-list-start type="date" value="${escapeHtml(listStartDate)}" /></label><label class="prospection-filter-field"><span><i class="fa-solid fa-calendar-check" aria-hidden="true"></i>Data final</span><input data-prospection-list-end type="date" value="${escapeHtml(listEndDate)}" /></label>` : ""}
        ${prospectionFilterFieldMarkup({ label: "Situação", icon: "fa-route", attribute: "data-prospection-status", value: listStatus, options: [["all", "Todas as situações"], ["open", "Ainda não voltaram"], ["returned", "Voltaram à loja"], ["returned_no_purchase", "Voltaram sem comprar"], ["purchased", "Compraram"], ["not_purchased", "Ainda não compraram"]] })}
        ${prospectionFilterFieldMarkup({ label: "Probabilidade", icon: "fa-gauge-high", attribute: "data-prospection-probability", value: listProbability, options: [["all", "Todas as probabilidades"], ...Object.entries(PROBABILITIES).map(([key, item]) => [key, item.label])] })}
        ${prospectionFilterFieldMarkup({ label: "Profissional", icon: "fa-user-tie", attribute: "data-prospection-professional", value: listProfessional, options: [["all", "Toda a equipe"], ["unassigned", "Sem profissional"], ...professionalNames.map((name) => [name, name])] })}
        ${prospectionFilterFieldMarkup({ label: "Categoria ou etiqueta", icon: "fa-tags", attribute: "data-prospection-tag", value: listTag, options: [["all", "Todas as etiquetas"], ["untagged", "Sem etiqueta"], ...tagNames.map((name) => [name, name])] })}
        ${prospectionFilterFieldMarkup({ label: "Dados de contato", icon: "fa-address-card", attribute: "data-prospection-contact", value: listContact, options: [["all", "Qualquer cadastro"], ["phone", "Com telefone"], ["cpf", "Com CPF"], ["both", "Com telefone e CPF"], ["no_phone", "Sem telefone"], ["no_identity", "Sem telefone nem CPF"]] })}
        ${prospectionFilterFieldMarkup({ label: "Ordenar resultados", icon: "fa-arrow-down-wide-short", attribute: "data-prospection-sort", value: listSort, options: [["recent", "Mais recentes primeiro"], ["oldest", "Mais antigos primeiro"], ["probability", "Maior probabilidade"], ["recent_return", "Retornos mais recentes"], ["recent_purchase", "Compras mais recentes"]] })}
      </div>
      <footer class="prospection-filter-footer"><span><i class="fa-solid fa-circle-check" aria-hidden="true"></i>${filterCount ? `${filterCount} filtro${filterCount === 1 ? "" : "s"} aplicado${filterCount === 1 ? "" : "s"}` : "Mostrando o recorte padrão de hoje"}</span><button type="button" data-prospection-action="close-list-filters">Ver resultados</button></footer>
    </div>`;
  }

  function prospectListPanelMarkup(storeId) {
    const filterCount = prospectionListFilterCount();
    const periodTitle = listPeriod === "today" ? ["Hoje", "Prospecções do dia"] : ["Acompanhamento", "Prospecções registradas"];
    const attendanceState = ensureAttendanceListState(storeId);
    const attendanceAccess = canUseAttendanceOpportunities(storeId);
    const isAttendanceMode = attendanceAccess && listMode === "attendances";
    return `<section id="prospectionListPanel" class="panel list-panel${isAttendanceMode ? " is-attendance-mode" : ""}" aria-labelledby="list-title">
      <div class="list-toolbar prospection-operation-list-toolbar">
        <div class="prospection-list-heading-row">
          <div class="panel-header list-header"><div><p class="eyebrow">${isAttendanceMode ? "Carteira de atendimentos" : periodTitle[0]}</p><h2 id="list-title">${isAttendanceMode ? "Atendimentos para prospectar" : periodTitle[1]}</h2>${isAttendanceMode ? `<span class="prospection-list-helper">Consulte o contexto antes de entrar em contato.</span>` : ""}</div></div>
          <div class="prospection-list-modes" role="group" aria-label="Visualização de prospecções">
            <button type="button" aria-pressed="${String(!isAttendanceMode)}" class="${!isAttendanceMode ? "is-active" : ""}" data-prospection-action="set-list-mode" data-list-mode="records"><i class="fa-solid fa-list-check" aria-hidden="true"></i><span>Registradas</span></button>
            ${attendanceAccess ? `<button type="button" aria-pressed="${String(isAttendanceMode)}" class="${isAttendanceMode ? "is-active" : ""}" data-prospection-action="set-list-mode" data-list-mode="attendances"><i class="fa-solid fa-user-clock" aria-hidden="true"></i><span>Para prospectar</span></button>` : ""}
          </div>
        </div>
        ${isAttendanceMode ? attendanceFiltersMarkup(attendanceState) : `<div class="search-row prospection-smart-search-row">
          <label class="search-label prospection-smart-search"><span>Buscar nas prospecções</span><span class="prospection-search-control"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input data-prospection-search type="search" value="${escapeHtml(listSearch)}" placeholder="Nome, telefone, CPF, anotação, profissional ou etiqueta" /></span></label>
          <div class="filter-menu">
            <button class="filter-button" type="button" data-prospection-action="toggle-filters" aria-expanded="${String(filtersOpen)}"><i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Filtros avançados</span>${filterCount ? `<span class="filter-count">${filterCount}</span>` : ""}</button>
            ${prospectionAdvancedFiltersMarkup(storeId, filterCount)}
          </div>
        </div>`}
      </div>
      <div id="prospectionRecords" class="prospects-list${isAttendanceMode ? " prospection-attendance-list" : ""}" role="region" aria-label="${isAttendanceMode ? "Atendimentos disponíveis para prospecção" : "Prospecções registradas"}" aria-live="polite" aria-busy="${String(isAttendanceMode && attendanceState.loading)}" tabindex="0">${isAttendanceMode ? attendanceOpportunityListMarkup(attendanceState) : recordListMarkup(storeId)}</div>
    </section>`;
  }

  function attendanceFiltersMarkup(state) {
    const types = Object.entries(ATTENDANCE_TYPES).map(([value, item]) => `<option value="${value}"${state.tag === value ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("");
    return `<div class="prospection-attendance-query">
      ${dateShortcutsMarkup("attendance", state.startDate, state.endDate)}
      <form id="prospectionAttendanceFilters" class="prospection-attendance-filters">
        <label class="prospection-attendance-search"><span>Buscar cliente</span><div><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input name="search" type="search" value="${escapeHtml(state.search)}" placeholder="Nome, telefone, CPF ou descrição" /></div></label>
        <label><span>Tipo</span><select name="tag">${types}</select></label>
        <label><span>Data inicial</span><input name="startDate" type="date" value="${escapeHtml(state.startDate)}" required /></label>
        <label><span>Data final</span><input name="endDate" type="date" value="${escapeHtml(state.endDate)}" required /></label>
        <button class="filter-button prospection-attendance-submit" type="submit"${state.loading ? " disabled" : ""}><i class="fa-solid ${state.loading ? "fa-circle-notch fa-spin" : "fa-filter"}" aria-hidden="true"></i>${state.loading ? "Buscando" : "Buscar atendimentos"}</button>
      </form>
    </div>`;
  }

  function attendanceOpportunityListMarkup(state) {
    if (state.loading && !state.rows.length) {
      return `<div class="prospection-attendance-state" role="status"><span><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i></span><strong>Buscando atendimentos</strong><p>Consultando apenas os registros desta empresa.</p></div>`;
    }
    if (state.error && !state.rows.length) {
      return `<div class="prospection-attendance-state is-error"><span><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></span><strong>Não foi possível carregar a lista</strong><p>${escapeHtml(state.error)}</p><button class="edit-button" type="button" data-prospection-action="retry-attendances"><i class="fa-solid fa-arrow-rotate-right" aria-hidden="true"></i>Tentar novamente</button></div>`;
    }
    if (!state.loaded) {
      return `<div class="prospection-attendance-state"><span><i class="fa-solid fa-address-book" aria-hidden="true"></i></span><strong>Encontre oportunidades nos atendimentos</strong><p>Escolha o tipo e o período. Você verá a descrição e quem atendeu antes de chamar o cliente.</p><button class="edit-button" type="button" data-prospection-action="retry-attendances"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>Buscar agora</button></div>`;
    }
    if (!state.rows.length) {
      return `<div class="prospection-attendance-state"><span><i class="fa-solid fa-user-check" aria-hidden="true"></i></span><strong>Nenhum atendimento neste filtro</strong><p>Tente outro tipo ou amplie o período da busca.</p></div>`;
    }
    const loaded = state.rows.length;
    return `<div class="prospection-attendance-results-heading"><div><strong>${state.total} atendimento${state.total === 1 ? "" : "s"}</strong><span>Contexto completo para uma abordagem melhor</span></div><span>${loaded} carregado${loaded === 1 ? "" : "s"}</span></div>
      ${state.rows.map(attendanceOpportunityCardMarkup).join("")}
      ${state.error ? `<p class="prospection-attendance-inline-error"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>${escapeHtml(state.error)}</p>` : ""}
      ${state.hasMore ? `<button class="prospection-attendance-more" type="button" data-prospection-action="load-more-attendances"${state.loading ? " disabled" : ""}><i class="fa-solid ${state.loading ? "fa-circle-notch fa-spin" : "fa-chevron-down"}" aria-hidden="true"></i>${state.loading ? "Carregando" : "Carregar mais atendimentos"}</button>` : `<p class="prospection-attendance-end"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>Todos os resultados do período foram carregados.</p>`}`;
  }

  function attendanceOpportunityCardMarkup(row) {
    const type = ATTENDANCE_TYPES[row.tag] || ATTENDANCE_TYPES.other;
    const phone = phoneDigits(row.phone || row.phoneNormalized);
    const resolution = prospectResolutionForAttendance(row);
    const existing = resolution.prospect;
    const value = row.tag === "purchase" ? row.purchaseValue || row.serviceValue : row.serviceValue;
    return `<article class="prospection-attendance-card" data-attendance-type="${escapeHtml(row.tag)}">
      <div class="prospection-attendance-card-head">
        <div class="prospection-attendance-person"><span>${escapeHtml(row.customerName.slice(0, 1).toUpperCase() || "C")}</span><div><h3>${escapeHtml(row.customerName)}</h3><p>${escapeHtml([row.phone, row.cpf].filter(Boolean).join(" · ") || "Contato não informado")}</p></div></div>
        <div class="prospection-attendance-badges"><span class="prospection-attendance-type"><i class="fa-solid ${type.icon}" aria-hidden="true"></i>${escapeHtml(row.tagLabel)}</span>${existing ? `<span class="prospection-attendance-existing"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>Já em Prospecções</span>` : resolution.ambiguous ? `<span class="prospection-attendance-ambiguous"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>${resolution.count} registros com esta identificação</span>` : ""}</div>
      </div>
      <div class="prospection-attendance-context"><small>Contexto do atendimento</small><p>${escapeHtml(row.description || "Nenhuma descrição foi informada neste atendimento.")}</p></div>
      <div class="prospection-attendance-meta">
        <span><i class="fa-solid fa-user-tie" aria-hidden="true"></i><small>Atendido por</small><strong>${escapeHtml(row.professionalName)}</strong></span>
        <span><i class="fa-solid fa-calendar-day" aria-hidden="true"></i><small>Data</small><strong>${escapeHtml(formatDateTime(row.attendedAt))}</strong></span>
        ${value ? `<span><i class="fa-solid fa-brazilian-real-sign" aria-hidden="true"></i><small>Valor</small><strong>${escapeHtml(formatCurrency(value))}</strong></span>` : ""}
        ${row.serviceOrder ? `<span><i class="fa-solid fa-receipt" aria-hidden="true"></i><small>OS</small><strong>${escapeHtml(row.serviceOrder)}</strong></span>` : ""}
      </div>
      <div class="prospection-attendance-actions">
        ${phone ? `<a class="phone-button" href="tel:${escapeHtml(phone)}"><i class="fa-solid fa-phone" aria-hidden="true"></i>Ligar</a>` : `<span class="prospection-attendance-no-phone"><i class="fa-solid fa-phone-slash" aria-hidden="true"></i>Sem telefone</span>`}
        ${existing ? `<button class="edit-button" type="button" data-prospection-action="edit-prospect" data-prospect-id="${escapeHtml(existing.id)}"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>Abrir prospecção</button>` : resolution.ambiguous ? `<button class="edit-button" type="button" data-prospection-action="review-duplicate-prospects" data-attendance-id="${escapeHtml(row.id)}"><i class="fa-solid fa-list" aria-hidden="true"></i>Revisar registros</button>` : `<button class="mark-returned-button" type="button" data-prospection-action="prefill-attendance" data-attendance-id="${escapeHtml(row.id)}"><i class="fa-solid fa-user-plus" aria-hidden="true"></i>Usar no cadastro</button>`}
      </div>
    </article>`;
  }

  function filteredStoreRows(storeId) {
    const query = normalize(listSearch);
    const queryPhone = normalizePhoneKey(listSearch);
    const probabilityRank = { green: 0, blue: 1, yellow: 2, red: 3 };
    const window = listPeriod === "custom" ? dateRange(listStartDate, listEndDate) : periodWindow(listPeriod);
    const rows = prospectsFor(storeId, "all").filter((row) => {
      if (!isInWindow(row.createdAt, window)) return false;
      const matchesQuery = !query
        || normalize([row.name, row.phone, row.cpf, row.notes, row.professionalName, ...row.tagValues].join(" ")).includes(query)
        || Boolean(queryPhone && normalizePhoneKey(row.phone) === queryPhone);
      const matchesStatus = listStatus === "all"
        || (listStatus === "open" && !row.returnedAt)
        || (listStatus === "returned" && row.returnedAt)
        || (listStatus === "returned_no_purchase" && row.returnedAt && !row.purchasedAt)
        || (listStatus === "purchased" && row.purchasedAt)
        || (listStatus === "not_purchased" && !row.purchasedAt);
      const matchesProbability = listProbability === "all" || row.probability === listProbability;
      const matchesProfessional = listProfessional === "all"
        || (listProfessional === "unassigned" && !row.professionalName)
        || normalize(row.professionalName) === normalize(listProfessional);
      const matchesTag = listTag === "all"
        || (listTag === "untagged" && !row.tagValues.length)
        || row.tagValues.some((tag) => normalize(tag) === normalize(listTag));
      const hasPhone = Boolean(normalizePhoneKey(row.phone));
      const hasCpf = onlyDigits(row.cpf).length === 11;
      const matchesContact = listContact === "all"
        || (listContact === "phone" && hasPhone)
        || (listContact === "cpf" && hasCpf)
        || (listContact === "both" && hasPhone && hasCpf)
        || (listContact === "no_phone" && !hasPhone)
        || (listContact === "no_identity" && !hasPhone && !hasCpf);
      return matchesQuery && matchesStatus && matchesProbability && matchesProfessional && matchesTag && matchesContact;
    });
    return rows.sort((a, b) => {
      if (listSort === "oldest") return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      if (listSort === "probability") {
        return (probabilityRank[a.probability] ?? 9) - (probabilityRank[b.probability] ?? 9)
          || new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      }
      if (listSort === "recent_return") return new Date(b.returnedAt || 0) - new Date(a.returnedAt || 0);
      if (listSort === "recent_purchase") return new Date(b.purchasedAt || 0) - new Date(a.purchasedAt || 0);
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    });
  }

  function recordListMarkup(storeId) {
    const rows = filteredStoreRows(storeId);
    if (!rows.length) return `<div class="empty-state is-visible"><strong>Nenhuma prospecção encontrada</strong><span>Ajuste os filtros ou registre um novo contato.</span></div>`;
    return rows.map(recordCardMarkup).join("");
  }

  function recordCardMarkup(row) {
    const probability = PROBABILITIES[row.probability];
    const phoneNumber = phoneDigits(row.phone);
    const phoneUrl = phoneNumber ? `tel:${phoneNumber}` : "";
    const info = `${row.professionalName ? `<div class="card-professional"><i class="fa-solid fa-user-check" aria-hidden="true"></i><span>Profissional</span><strong>${escapeHtml(row.professionalName)}</strong></div>` : ""}${row.purchasedAt && (row.purchaseAmount || row.purchaseOrder) ? `<div class="card-purchase-info"><i class="fa-solid fa-receipt" aria-hidden="true"></i><span>Compra</span>${row.purchaseAmount ? `<strong>${formatCurrency(row.purchaseAmount)}</strong>` : ""}${row.purchaseOrder ? `<em>${escapeHtml(row.purchaseOrder)}</em>` : ""}</div>` : ""}`;
    return `<article class="prospect-card" data-color="${escapeHtml(row.probability)}">
      <div class="card-main">
        <div class="card-title-block"><div class="card-title-row"><h3 class="card-name">${escapeHtml(row.name)}</h3></div><div class="card-meta">${row.phone ? `<span class="meta-chip">${escapeHtml(row.phone)}</span>` : ""}${row.cpf ? `<span class="meta-chip">${escapeHtml(row.cpf)}</span>` : ""}${!row.phone && !row.cpf ? `<span class="meta-chip">Sem telefone ou CPF</span>` : ""}</div></div>
        <div class="card-badges"><span class="color-badge">${escapeHtml(probability.label)}</span>${row.tagValues.length ? `<div class="card-tags">${row.tagValues.map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}</div>
      </div>
      ${row.notes ? `<p class="card-notes">${escapeHtml(row.notes)}</p>` : ""}
      ${info ? `<div class="card-info-row">${info}</div>` : ""}
      <div class="card-bottom">
        <div class="card-actions">
          ${phoneUrl ? `<a class="phone-button" href="${phoneUrl}"><i class="fa-solid fa-phone" aria-hidden="true"></i>Ligar</a>` : ""}
          ${!row.returnedAt ? `<button class="mark-returned-button" type="button" data-prospection-action="toggle-returned" data-prospect-id="${row.id}" data-next-value="true">Registrar volta</button>` : !row.purchasedAt ? `<button class="unmark-returned-button" type="button" data-prospection-action="toggle-returned" data-prospect-id="${row.id}" data-next-value="false">Tirar volta</button>` : ""}
          <button class="${row.purchasedAt ? "unmark-purchased-button" : "mark-purchased-button"}" type="button" data-prospection-action="${row.purchasedAt ? "unmark-purchased" : "open-purchase"}" data-prospect-id="${row.id}">${row.purchasedAt ? "Tirar compra" : "Registrar compra"}</button>
          <button class="edit-button" type="button" data-prospection-action="edit-prospect" data-prospect-id="${row.id}"><i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>Editar</button>
          <button class="delete-button" type="button" data-prospection-action="confirm-delete" data-prospect-id="${row.id}">Excluir</button>
        </div>
        <div class="card-footer-meta"><div class="created-date-block"><strong>Registrado</strong><em>${escapeHtml(formatDateTimeWithWeekday(row.createdAt))}</em></div><span class="return-badge${row.returnedAt ? " is-returned" : ""}">${row.returnedAt ? `<i class="fa-solid fa-check" aria-hidden="true"></i><span>Voltou</span>` : "Não voltou"}</span>${row.purchasedAt ? `<span class="purchase-badge is-purchased"><i class="fa-solid fa-bag-shopping" aria-hidden="true"></i><span>Comprou</span></span>` : ""}</div>
      </div>
    </article>`;
  }

  function renderRecordList() {
    const container = root.querySelector("#prospectionRecords");
    if (container && selectedStoreId) container.innerHTML = recordListMarkup(selectedStoreId);
  }

  function renderProspectListPanel({ focusSelector = "", scrollTop } = {}) {
    const panel = root.querySelector("#prospectionListPanel");
    if (!panel || !selectedStoreId) return;
    const previousList = panel.querySelector("#prospectionRecords");
    const nextScrollTop = Number.isFinite(scrollTop) ? scrollTop : Number(previousList?.scrollTop || 0);
    panel.outerHTML = prospectListPanelMarkup(selectedStoreId);
    scheduleWorkspaceSizing();
    const nextList = root.querySelector("#prospectionRecords");
    if (nextList) nextList.scrollTop = nextScrollTop;
    if (focusSelector) {
      requestAnimationFrame(() => root.querySelector(focusSelector)?.focus({ preventScroll: true }));
    }
  }

  async function loadAttendanceOpportunities({ append = false } = {}) {
    const requestedStoreId = bridge.profile.role === "store" ? String(bridge.profile.storeId || "") : String(selectedStoreId || "");
    if (!requestedStoreId) {
      bridge.notify("Selecione um cliente para consultar os atendimentos.", "error");
      return;
    }
    if (!canUseAttendanceOpportunities(requestedStoreId)) {
      listMode = "records";
      attendanceListRequest += 1;
      if (attendanceListState) attendanceListState.loading = false;
      renderProspectListPanel({ scrollTop: 0 });
      bridge.notify("Atendimentos não foi ativado para este cliente.", "error");
      return;
    }
    const state = ensureAttendanceListState(requestedStoreId);
    if (state.loading || (append && !state.hasMore)) return;
    if (state.startDate && state.endDate && state.startDate > state.endDate) {
      bridge.notify("A data inicial não pode ser posterior à data final.", "error");
      return;
    }

    const request = ++attendanceListRequest;
    state.loading = true;
    state.error = "";
    if (!append) {
      state.rows = [];
      state.total = 0;
      state.hasMore = false;
    }
    renderProspectListPanel({ scrollTop: append ? undefined : 0 });

    try {
      const raw = await bridge.rpc("lc_list_attendances_v3", {
        p_store_id: requestedStoreId,
        p_search: state.search || null,
        p_tag: state.tag === "all" ? null : state.tag,
        p_professional_id: null,
        p_professional_name: null,
        p_link_status: null,
        p_start_date: state.startDate || null,
        p_end_date: state.endDate || null,
        p_limit: 50,
        p_offset: append ? state.rows.length : 0,
      });
      if (!active || request !== attendanceListRequest || listMode !== "attendances" || selectedStoreId !== requestedStoreId || attendanceListState !== state) return;
      const page = unwrapAttendancePage(raw, requestedStoreId);
      if (append) {
        const known = new Set(state.rows.map((row) => row.id));
        state.rows = [...state.rows, ...page.rows.filter((row) => !known.has(row.id))];
      } else {
        state.rows = page.rows;
      }
      state.total = page.total;
      state.hasMore = page.hasMore;
      state.loaded = true;
    } catch (error) {
      if (!active || request !== attendanceListRequest || attendanceListState !== state) return;
      state.error = readableError(error);
      state.loaded = true;
    } finally {
      if (request === attendanceListRequest && attendanceListState === state) {
        state.loading = false;
        if (listMode === "attendances" && selectedStoreId === requestedStoreId) {
          renderProspectListPanel({ focusSelector: "#prospectionRecords" });
        }
      }
    }
  }

  function applyAttendanceFilters(form) {
    const data = new FormData(form);
    const state = ensureAttendanceListState();
    const startDate = String(data.get("startDate") || "");
    const endDate = String(data.get("endDate") || "");
    if (!startDate || !endDate) {
      bridge.notify("Informe a data inicial e a data final.", "error");
      return;
    }
    if (startDate > endDate) {
      bridge.notify("A data inicial não pode ser posterior à data final.", "error");
      return;
    }
    state.search = String(data.get("search") || "").trim();
    state.tag = ATTENDANCE_TYPES[String(data.get("tag") || "budget")] ? String(data.get("tag")) : "budget";
    state.startDate = startDate;
    state.endDate = endDate;
    state.loaded = false;
    state.error = "";
    if (state.loading) {
      attendanceListRequest += 1;
      state.loading = false;
    }
    loadAttendanceOpportunities();
  }

  function setListMode(nextMode) {
    const safeMode = nextMode === "attendances" ? "attendances" : "records";
    if (safeMode === "attendances" && !canUseAttendanceOpportunities()) {
      bridge.notify("Atendimentos não foi ativado para este cliente.", "error");
      return;
    }
    if (listMode === safeMode) return;
    listMode = safeMode;
    filtersOpen = false;
    attendanceListRequest += 1;
    if (attendanceListState) attendanceListState.loading = false;
    renderProspectListPanel({
      focusSelector: `[data-prospection-action="set-list-mode"][data-list-mode="${safeMode}"]`,
      scrollTop: 0,
    });
    const state = ensureAttendanceListState();
    if (safeMode === "attendances" && !state.loaded) loadAttendanceOpportunities();
  }

  function prefillProspectFromAttendance(attendanceId) {
    const state = ensureAttendanceListState();
    const attendance = state.rows.find((row) => row.id === attendanceId);
    if (!attendance || attendance.storeId !== selectedStoreId) {
      bridge.notify("Este atendimento não está mais disponível na lista.", "error");
      return;
    }
    const resolution = prospectResolutionForAttendance(attendance);
    if (resolution.ambiguous) {
      reviewDuplicateProspects(attendanceId);
      return;
    }
    if (resolution.prospect) {
      editingId = resolution.prospect.id;
      prospectPrefill = null;
    } else {
      const activeProfessional = professionalsFor(selectedStoreId).find((row) => row.id === attendance.professionalId);
      const context = [
        `Atendimento de ${formatDateTime(attendance.attendedAt)} por ${attendance.professionalName}.`,
        attendance.description,
        attendance.serviceOrder ? `OS: ${attendance.serviceOrder}.` : "",
      ].filter(Boolean).join(" ").slice(0, 2000);
      editingId = "";
      prospectPrefill = {
        name: attendance.customerName,
        phone: attendance.phone,
        cpf: attendance.cpf,
        notes: context,
        probability: "blue",
        professionalId: activeProfessional?.id || "",
        tagValues: [],
      };
    }
    render();
    requestAnimationFrame(() => {
      const form = root.querySelector("#prospectForm");
      form?.scrollIntoView({ behavior: "smooth", block: "start" });
      form?.querySelector('[name="name"]')?.focus({ preventScroll: true });
    });
    bridge.notify(resolution.prospect ? "A prospecção existente foi aberta." : "Atendimento carregado no cadastro. Revise e registre a prospecção.");
  }

  function reviewDuplicateProspects(attendanceId) {
    const state = ensureAttendanceListState();
    const attendance = state.rows.find((row) => row.id === attendanceId);
    if (!attendance || attendance.storeId !== selectedStoreId) {
      bridge.notify("Este atendimento não está mais disponível na lista.", "error");
      return;
    }
    listSearch = attendance.phone || attendance.phoneNormalized || attendance.cpf;
    listStatus = "all";
    listProbability = "all";
    listProfessional = "all";
    listTag = "all";
    listContact = "all";
    listSort = "recent";
    listPeriod = "all";
    listMode = "records";
    filtersOpen = false;
    attendanceListRequest += 1;
    state.loading = false;
    renderProspectListPanel({ focusSelector: "[data-prospection-search]", scrollTop: 0 });
    bridge.notify("Encontramos mais de uma prospecção com esta identificação. Revise os registros antes de continuar.");
  }

  function forceCloseDialogs({ preserveConfiguration = false } = {}) {
    root.querySelectorAll(".prospection-dialog-backdrop").forEach((dialog) => dialog.remove());
    root.querySelectorAll(".prospection-unsaved-backdrop").forEach((dialog) => dialog.remove());
    document.body.classList.remove("is-modal-open");
    pendingPurchaseId = "";
    importDraft = null;
    analysisRecordFilters = null;
    pendingConfigurationTransition = null;
    if (!preserveConfiguration) configurationSession = null;
  }

  function closeDialogs() {
    bonusRequest += 1;
    forceCloseDialogs();
  }

  function openDialog(markup) {
    forceCloseDialogs();
    root.insertAdjacentHTML("beforeend", markup);
    document.body.classList.add("is-modal-open");
    requestAnimationFrame(() => root.querySelector(".prospection-dialog-close")?.focus());
  }

  function dialogShell({ eyebrow, title, body, wide = false }) {
    return `<div class="prospection-dialog-backdrop"><section class="prospection-dialog${wide ? " is-wide" : ""}" role="dialog" aria-modal="true"><header class="prospection-dialog-header"><div><p class="eyebrow">${escapeHtml(eyebrow)}</p><h2>${escapeHtml(title)}</h2></div><button class="prospection-dialog-close" type="button" data-prospection-action="close-dialog" aria-label="Fechar"><i class="fa-solid fa-xmark"></i></button></header><div class="prospection-dialog-body">${body}</div></section></div>`;
  }

  function openPurchaseDialog(prospectId) {
    const row = prospects.find((item) => item.id === prospectId);
    if (!row) return;
    openDialog(dialogShell({
      eyebrow: "Resultado comercial",
      title: `Registrar compra de ${row.name}`,
      body: `<form id="prospectionPurchaseForm" class="prospection-config-list"><div class="prospection-purchase-grid"><label class="prospection-field">Valor da compra<input name="purchaseAmount" type="text" inputmode="decimal" placeholder="R$ 0,00" required /></label><label class="prospection-field">Número da OS<input name="purchaseOrder" type="text" maxlength="80" placeholder="OS 1234" required /></label></div><p class="prospection-form-message" data-dialog-message></p><button class="prospection-button" type="submit"><i class="fa-solid fa-check"></i>Confirmar compra</button></form>`,
    }));
    pendingPurchaseId = row.id;
  }

  function openConfirmDialog({ title, message, action, id, idName = "prospect", cancelStoreId = "" }) {
    openDialog(dialogShell({
      eyebrow: "Confirmação",
      title,
      body: `<p class="prospection-record-notes">${escapeHtml(message)}</p><div class="prospection-account-actions"><button class="prospection-button is-secondary" type="button" data-prospection-action="${cancelStoreId ? "open-configuration" : "close-dialog"}"${cancelStoreId ? ` data-store-id="${escapeHtml(cancelStoreId)}"` : ""}>Cancelar</button><button class="prospection-button is-danger" type="button" data-prospection-action="${action}" data-${escapeHtml(idName)}-id="${escapeHtml(id)}">Confirmar</button></div>`,
    }));
  }

  function professionalRanking(storeIds, rows = prospectsFor(storeIds)) {
    const byProfessional = new Map();
    rows.forEach((row) => {
      const key = row.professionalId || `name:${normalize(row.professionalName || "Sem profissional")}`;
      if (!byProfessional.has(key)) byProfessional.set(key, { name: row.professionalName || "Sem profissional", total: 0, returned: 0, purchased: 0, bonus: 0 });
      const item = byProfessional.get(key);
      item.total += 1;
      if (row.returnedAt) item.returned += 1;
      if (row.purchasedAt) item.purchased += 1;
      if (isBonusEligible(row)) item.bonus += settingsFor(row.storeId).bonusAmount;
    });
    return [...byProfessional.values()].sort((a, b) => b.purchased - a.purchased || b.returned - a.returned || b.total - a.total);
  }

  function calendarMarkup(storeId, context = null) {
    const scope = context || currentAnalysisContext();
    const activeCalendarDate = scope.calendarDate || analysisLocalDate(scope.startDate);
    const year = activeCalendarDate.getFullYear();
    const month = activeCalendarDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const offset = (firstDay.getDay() + 6) % 7;
    const days = new Date(year, month + 1, 0).getDate();
    const goal = analysisSettingsFor(storeId, context).dailyGoal;
    const storeRows = analysisRowsForContext(scope);
    const weekdays = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
    const cells = weekdays.map((weekday) => `<div class="weekday-cell">${weekday}</div>`);
    cells.push(...Array.from({ length: offset }, () => `<div class="calendar-empty"></div>`));
    for (let day = 1; day <= days; day += 1) {
      const start = new Date(year, month, day);
      const key = formatDateInput(start);
      const inRange = key >= scope.startDate && key <= scope.endDate;
      const dayWindow = analysisDateWindow(key, key);
      const dayRows = storeRows.filter((row) => isInWindow(row.createdAt, dayWindow));
      const count = dayRows.length;
      const returnedCount = dayRows.filter((row) => Boolean(row.returnedAt)).length;
      const purchasedCount = dayRows.filter((row) => Boolean(row.purchasedAt)).length;
      const ratio = Math.min(count / Math.max(1, goal), 1);
      const darkMode = document.body.classList.contains("is-dark");
      const hue = Math.round((darkMode ? 0 : 4) + ratio * (darkMode ? 142 : 126));
      const lightness = Math.round((darkMode ? 22 : 88) + ratio * (darkMode ? 16 : -38));
      const background = `hsl(${hue} 76% ${lightness}%)`;
      const color = darkMode || ratio > 0.58 ? "#ffffff" : "#0f172a";
      const isToday = key === analysisDateKey();
      cells.push(`<div class="calendar-day${isToday ? " is-today" : ""}${!inRange ? " is-outside-period" : ""}${count > goal ? " is-over-goal" : ""}" data-analysis-calendar-date="${key}" data-analysis-calendar-count="${count}" style="background:${background};color:${color}" title="${inRange ? `${count} prospecções criadas neste dia; dessas, ${returnedCount} retornaram e ${purchasedCount} compraram` : "Fora do período aplicado na análise"}"><span class="calendar-day-number">${day}</span><strong class="calendar-day-count">${inRange ? count : "—"}</strong></div>`);
    }
    const monthLabel = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(firstDay);
    const titleId = context?.embedded ? "embedded-prospection-calendar-title" : "prospection-calendar-title";
    return `<section class="calendar-panel" aria-labelledby="${titleId}"><div class="calendar-header"><div><h3 id="${titleId}">Calendário de prospecções</h3><p>Mesmo período da análise. As setas selecionam o mês completo.</p></div><div class="calendar-controls"><button class="prospection-button is-quiet" type="button" ${analysisActionAttributes(context, "calendar-prev")} aria-label="Mês anterior"><i class="fa-solid fa-chevron-left"></i></button><strong>${escapeHtml(monthLabel)}</strong><button class="prospection-button is-quiet" type="button" ${analysisActionAttributes(context, "calendar-next")} aria-label="Próximo mês"><i class="fa-solid fa-chevron-right"></i></button></div></div><div class="calendar-grid" role="grid" aria-label="Prospecções de ${escapeHtml(monthLabel)}">${cells.join("")}</div></section>`;
  }

  function insightScopeStoreId(requestedStoreId = "") {
    if (bridge.profile.role === "store") return bridge.profile.storeId;
    const candidates = [requestedStoreId, selectedStoreId, analysisStoreId, bonusStoreId].filter(Boolean);
    const allowed = new Set(licensedScopedStores().map((store) => store.id));
    return candidates.find((storeId) => allowed.has(storeId)) || licensedScopedStores()[0]?.id || "";
  }

  function insightStoreIds(requestedStoreId = "") {
    const storeId = insightScopeStoreId(requestedStoreId);
    return storeId ? [storeId] : [];
  }

  function professionalFilterOptions(storeIds, selectedValue = "all", context = null) {
    const allowed = new Set(storeIds);
    const values = new Map();
    analysisProfessionalSource(context).filter((row) => allowed.has(row.storeId)).forEach((row) => values.set(row.id, row.name));
    analysisProspectSource(context).filter((row) => allowed.has(row.storeId) && row.professionalName).forEach((row) => {
      values.set(row.professionalId || `name:${normalize(row.professionalName)}`, row.professionalName);
    });
    return `<option value="all"${selectedValue === "all" ? " selected" : ""}>Todos os responsáveis</option>${[...values.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR")).map(([id, name]) => `<option value="${escapeHtml(id)}"${selectedValue === id ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}`;
  }

  function matchesProfessionalFilter(row, selectedValue) {
    if (!selectedValue || selectedValue === "all") return true;
    if (selectedValue.startsWith("name:")) return `name:${normalize(row.professionalName || "Sem responsável")}` === selectedValue;
    return row.professionalId === selectedValue;
  }

  function insightStoreOptions(selectedValue = "") {
    const allowedStores = licensedScopedStores();
    if (bridge.profile.role === "store") return `<option value="${escapeHtml(bridge.profile.storeId)}">${escapeHtml(storeById(bridge.profile.storeId)?.name || "Minha empresa")}</option>`;
    return allowedStores.map((store) => `<option value="${escapeHtml(store.id)}"${selectedValue === store.id ? " selected" : ""}>${escapeHtml(store.name)}</option>`).join("");
  }

  function insightIdentityMarkup(store, helper, context = null) {
    if (!store) return "";
    const config = analysisSettingsFor(store.id, context);
    return `<section class="prospection-insight-identity" style="--account-color:${escapeHtml(config.accentColor)}">
      <div class="prospection-account-identity">${accountVisual(store.avatarUrl || "", store.name, "fa-store", config.logoBackgroundColor)}<div><small>Dados isolados deste cliente</small><strong>${escapeHtml(store.name)}</strong><span>${escapeHtml(helper)}</span></div></div>
      <span class="prospection-scope-lock"><i class="fa-solid fa-lock"></i>Sem mistura de contas</span>
    </section>`;
  }

  function shortcutRange(shortcut) {
    const today = startOfDay(new Date());
    if (shortcut === "this-week") return { start: startOfWeek(today), end: today };
    if (shortcut === "last-week") {
      const currentStart = startOfWeek(today);
      return { start: addDays(currentStart, -7), end: addDays(currentStart, -1) };
    }
    if (shortcut === "last-month") {
      const currentStart = startOfMonth(today);
      return { start: addMonths(currentStart, -1), end: addDays(currentStart, -1) };
    }
    return { start: startOfMonth(today), end: today };
  }

  function shortcutIsActive(shortcut, startValue, endValue) {
    const range = shortcutRange(shortcut);
    return startValue === formatDateInput(range.start) && endValue === formatDateInput(range.end);
  }

  function dateShortcutsMarkup(target, startValue, endValue, context = null) {
    const definitions = [["this-week", "Esta semana"], ["last-week", "Semana passada"], ["this-month", "Este mês"], ["last-month", "Mês passado"]];
    return `<div class="prospection-date-shortcuts" aria-label="Atalhos de período">${definitions.map(([value, label]) => `<button class="prospection-button is-quiet${shortcutIsActive(value, startValue, endValue) ? " is-active" : ""}" type="button" ${analysisActionAttributes(context, "apply-date-shortcut")} data-shortcut-target="${target}" data-shortcut-value="${value}">${label}</button>`).join("")}</div>`;
  }

  function insightKpisMarkup(rows, { bonusRows = rows, purchaseRows = rows } = {}) {
    const metrics = metricsFor(rows);
    const purchasedRows = purchaseRows.filter((row) => row.purchasedAt);
    const revenue = purchasedRows.reduce((sum, row) => sum + row.purchaseAmount, 0);
    const ticket = purchasedRows.length ? revenue / purchasedRows.length : 0;
    const eligible = bonusRows.filter(isBonusEligible);
    const totalBonus = bonusFor(eligible);
    const definitions = [
      ["fa-phone", "Prospecções", rows.length, "Registros no período"],
      ["fa-store", "Retornaram", metrics.returned, `${metrics.returnRate}% de retorno`],
      ["fa-bag-shopping", "Compraram", purchasedRows.length, `${percentage(purchasedRows.length, rows.length)}% sobre as prospecções`],
      ["fa-sack-dollar", "Faturamento", formatCurrency(revenue), `${formatCurrency(ticket)} de ticket médio`],
      ["fa-gift", "Bonificação", formatCurrency(totalBonus), `${eligible.length} compras válidas`],
    ];
    return `<section class="prospection-insight-kpis">${definitions.map(([icon, label, value, helper]) => `<article><i class="fa-solid ${icon}"></i><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(helper)}</small></article>`).join("")}</section>`;
  }

  function funnelMarkup(rows) {
    const total = rows.length;
    const returned = rows.filter((row) => row.returnedAt).length;
    const purchased = rows.filter((row) => row.purchasedAt).length;
    const stages = [["Prospecções", total, 100, "#2f80ed"], ["Retornaram", returned, percentage(returned, total), "#d48616"], ["Compraram", purchased, percentage(purchased, total), "#16855f"]];
    return `<div class="prospection-funnel">${stages.map(([label, value, percent, color]) => `<div><span><strong>${escapeHtml(label)}</strong><em>${value} · ${percent}%</em></span><i><b style="--funnel-width:${Math.max(value ? 5 : 0, percent)}%;--funnel-color:${color}"></b></i></div>`).join("")}</div>`;
  }

  function rangeTrendMarkup(rows, startValue, endValue) {
    const range = dateRange(startValue, endValue);
    const start = range.start || addDays(startOfDay(new Date()), -13);
    const end = range.end || addDays(startOfDay(new Date()), 1);
    const durationDays = Math.max(1, Math.ceil((end - start) / 86400000));
    const bucketCount = Math.min(14, durationDays);
    const bucketSize = Math.max(1, Math.ceil(durationDays / bucketCount));
    const buckets = Array.from({ length: bucketCount }, (_, index) => {
      const bucketStart = addDays(start, index * bucketSize);
      const bucketEnd = new Date(Math.min(end.getTime(), addDays(bucketStart, bucketSize).getTime()));
      return {
        label: new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(bucketStart),
        value: rows.filter((row) => isInWindow(row.createdAt, { start: bucketStart, end: bucketEnd })).length,
      };
    }).filter((bucket, index) => index === 0 || addDays(start, index * bucketSize) < end);
    const max = Math.max(1, ...buckets.map((bucket) => bucket.value));
    return `<div class="prospection-mini-chart" style="--chart-columns:${buckets.length}">${buckets.map((bucket) => `<div class="prospection-chart-column" title="${bucket.value} prospecções"><div class="prospection-chart-bar-wrap"><i class="prospection-chart-bar" style="--height:${Math.max(bucket.value ? 5 : 2, (bucket.value / max) * 100)}%"></i></div><span>${escapeHtml(bucket.label)}</span></div>`).join("")}</div>`;
  }

  function professionalPerformanceRows(rows) {
    const grouped = new Map();
    rows.forEach((row) => {
      const key = row.professionalId || `name:${normalize(row.professionalName || "Sem responsável")}`;
      if (!grouped.has(key)) grouped.set(key, { id: key, name: row.professionalName || "Sem responsável", total: 0, returned: 0, purchased: 0, revenue: 0, bonus: 0 });
      const item = grouped.get(key);
      item.total += 1;
      if (row.returnedAt) item.returned += 1;
      if (row.purchasedAt) { item.purchased += 1; item.revenue += row.purchaseAmount; }
      if (isBonusEligible(row)) item.bonus += settingsFor(row.storeId).bonusAmount;
    });
    return [...grouped.values()].sort((a, b) => b.purchased - a.purchased || b.revenue - a.revenue || b.returned - a.returned);
  }

  function professionalPerformanceMarkup(rows, { interactive = false } = {}) {
    const performance = professionalPerformanceRows(rows);
    if (!performance.length) return emptyMarkup("Nenhum responsável no período", "Registre o responsável nas prospecções para liberar o comparativo individual.");
    return `<div class="prospection-performance-table${interactive ? " is-interactive" : ""}" role="table"><div class="prospection-performance-head" role="row"><span>Responsável</span><span>Feitas</span><span>Retornaram</span><span>Compraram</span><span>Faturamento</span><span>Bônus</span>${interactive ? "<span>Registros</span>" : ""}</div>${performance.map((row, index) => `<div class="prospection-performance-row" role="row"><span><b>${index + 1}</b><strong>${escapeHtml(row.name)}</strong></span><span>${row.total}</span><span>${row.returned}<small>${percentage(row.returned, row.total)}%</small></span><span>${row.purchased}<small>${percentage(row.purchased, row.total)}%</small></span><span>${formatCurrency(row.revenue)}</span><span class="is-bonus">${formatCurrency(row.bonus)}</span>${interactive ? `<span><button class="prospection-button is-quiet" type="button" data-prospection-action="show-professional-records" data-professional-id="${escapeHtml(row.id)}">Ver lista</button></span>` : ""}</div>`).join("")}</div>`;
  }

  function storePerformanceMarkup(rows, storeIds) {
    const entries = storeIds.map((storeId) => {
      const store = storeById(storeId) || { name: "Cliente" };
      const storeRows = rows.filter((row) => row.storeId === storeId);
      const metrics = metricsFor(storeRows);
      return { store, metrics, revenue: storeRows.reduce((sum, row) => sum + (row.purchasedAt ? row.purchaseAmount : 0), 0) };
    }).sort((a, b) => b.metrics.purchased - a.metrics.purchased || b.revenue - a.revenue);
    if (entries.length <= 1) return "";
    return `<article class="prospection-panel prospection-store-comparison"><div class="prospection-panel-heading"><div><p class="eyebrow">Clientes</p><h3>Desempenho da carteira</h3><span>Comparação por cliente no mesmo período.</span></div></div><div class="prospection-ranking">${entries.map((entry, index) => `<div class="prospection-ranking-row"><span class="prospection-ranking-position">${index + 1}</span><div class="prospection-ranking-name"><strong>${escapeHtml(entry.store.name)}</strong><span>${entry.metrics.total} feitas · ${entry.metrics.returned} retornaram</span></div><div class="prospection-ranking-value"><strong>${entry.metrics.conversion}%</strong><span>${formatCurrency(entry.revenue)}</span></div></div>`).join("")}</div></article>`;
  }

  function analysisProspectSource(context = null) {
    return Array.isArray(context?.prospects) ? context.prospects : prospects;
  }

  function analysisProfessionalSource(context = null) {
    return Array.isArray(context?.professionals) ? context.professionals : professionals;
  }

  function analysisTagSource(context = null) {
    return Array.isArray(context?.tags) ? context.tags : tags;
  }

  function analysisSettingsFor(storeId, context = null) {
    if (!context) return settingsFor(storeId);
    return context.settings.find((item) => item.storeId === storeId) || { storeId, ...DEFAULT_SETTINGS };
  }

  function analysisActionAttributes(context, action) {
    const attribute = context?.embedded ? "data-embedded-prospection-action" : "data-prospection-action";
    return `${attribute}="${escapeHtml(action)}"`;
  }

  function analysisProfessionalMatches(row, selectedValue, context = null) {
    return matchesProfessionalFilter(row, selectedValue ?? context?.professionalId ?? analysisProfessionalId);
  }

  function analysisDateKey(value = new Date()) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
    const get = (type) => parts.find((part) => part.type === type)?.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  function analysisLocalDate(key) {
    return new Date(`${key}T12:00:00`);
  }

  function analysisDayStart(key) {
    const [year, month, day] = key.split("-").map(Number);
    const target = Date.UTC(year, month - 1, day);
    let instant = target;
    const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const parts = formatter.formatToParts(new Date(instant));
      const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
      const rendered = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
      const difference = target - rendered;
      if (!difference) break;
      instant += difference;
    }
    return new Date(instant);
  }

  function analysisDateWindow(startDate, endDate) {
    return { start: analysisDayStart(startDate), end: analysisDayStart(formatDateInput(addDays(analysisLocalDate(endDate), 1))) };
  }

  function analysisPresetRange(period, anchor = analysisDateKey()) {
    const date = analysisLocalDate(anchor);
    let start = date;
    let end = date;
    if (period === "weekly") {
      start = startOfWeek(date);
      end = addDays(start, 6);
    } else if (period === "monthly") {
      start = startOfMonth(date);
      end = addDays(addMonths(start, 1), -1);
    } else if (period === "yearly") {
      start = new Date(date.getFullYear(), 0, 1, 12);
      end = new Date(date.getFullYear(), 11, 31, 12);
    }
    return { startDate: formatDateInput(start), endDate: formatDateInput(end) };
  }

  function moveAnalysisCalendar(context, direction) {
    const reference = context.calendarDate || analysisLocalDate(context.startDate || analysisDateKey());
    const month = addMonths(reference, direction);
    const range = analysisPresetRange("monthly", formatDateInput(month));
    if (context.embedded) {
      Object.assign(context.state, range, { period: "monthly", calendarDate: month, recordFilters: null });
      renderEmbeddedProspectionContent(context.state);
    } else {
      analysisStartDate = range.startDate;
      analysisEndDate = range.endDate;
      analysisPeriod = "monthly";
      calendarDate = month;
      analysisRecordFilters = null;
      openAnalysis(context.storeId, { preserveFilters: true });
    }
  }

  function createAnalysisQueryFilters() {
    return { search: "", tag: "all", probability: "all", returned: "all", purchased: "all" };
  }

  function readAnalysisQueryFilters(data) {
    const filters = createAnalysisQueryFilters();
    Object.keys(filters).forEach((key) => { filters[key] = String(data.get(key) || filters[key]).trim(); });
    if (!Object.hasOwn(PROBABILITIES, filters.probability)) filters.probability = "all";
    ["returned", "purchased"].forEach((key) => { if (!["all", "yes", "no"].includes(filters[key])) filters[key] = "all"; });
    return filters;
  }

  function validateAnalysisDateRange(startDate, endDate, integration) {
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
      && !Number.isNaN(new Date(`${value}T12:00:00`).getTime())
      && formatDateInput(new Date(`${value}T12:00:00`)) === value;
    const message = !validDate(startDate) || !validDate(endDate)
      ? "Informe datas inicial e final válidas para a análise."
      : startDate > endDate ? "A data inicial não pode ser posterior à data final." : "";
    if (message) integration?.notify?.(message, "error");
    return !message;
  }

  function matchesAnalysisQueryFilters(row, filters = createAnalysisQueryFilters()) {
    if (filters.tag !== "all" && !(row.tagValues || []).some((tag) => normalize(tag) === filters.tag)) return false;
    if (filters.probability !== "all" && row.probability !== filters.probability) return false;
    if (filters.returned !== "all" && Boolean(row.returnedAt) !== (filters.returned === "yes")) return false;
    if (filters.purchased !== "all" && Boolean(row.purchasedAt) !== (filters.purchased === "yes")) return false;
    const query = normalize(filters.search);
    return !query || normalize([row.name, row.phone, row.cpf, row.notes, row.professionalName, row.purchaseOrder, ...(row.tagValues || [])].join(" ")).includes(query);
  }

  function analysisQueryMatches(row, context = null) {
    return matchesAnalysisQueryFilters(row, context?.queryFilters || analysisQueryFilters);
  }

  function analysisProfessionalLabel(context) {
    if (!context.professionalId || context.professionalId === "all") return "Todos os responsáveis";
    const professional = analysisProfessionalSource(context).find((item) => item.storeId === context.storeId && item.id === context.professionalId);
    const record = analysisProspectSource(context).find((item) => item.storeId === context.storeId && matchesProfessionalFilter(item, context.professionalId));
    return professional?.name || record?.professionalName || "Sem responsável";
  }

  function selectAnalysisProfessional(context, professionalId) {
    if (context.embedded) {
      context.state.professionalId = professionalId;
      context.state.recordFilters = null;
      renderEmbeddedProspectionContent(context.state);
    } else {
      analysisProfessionalId = professionalId;
      analysisRecordFilters = null;
      openAnalysis(context.storeId, { preserveFilters: true });
    }
    const owner = context.embedded ? context.state.root : root;
    owner.querySelector("[data-analysis-scope-focus]")?.focus({ preventScroll: true });
  }

  function clearAnalysisFilters(context) {
    const today = analysisLocalDate(analysisDateKey());
    if (context.embedded) {
      Object.assign(context.state, { period: "monthly", professionalId: "all", queryFilters: createAnalysisQueryFilters(), startDate: formatDateInput(startOfMonth(today)), endDate: formatDateInput(today), calendarDate: today, recordFilters: null });
      renderEmbeddedProspectionContent(context.state);
    } else {
      analysisPeriod = "monthly";
      analysisProfessionalId = "all";
      analysisQueryFilters = createAnalysisQueryFilters();
      analysisStartDate = formatDateInput(startOfMonth(today));
      analysisEndDate = formatDateInput(today);
      calendarDate = today;
      analysisRecordFilters = null;
      openAnalysis(context.storeId, { preserveFilters: true });
    }
    const owner = context.embedded ? context.state.root : root;
    owner.querySelector("[data-analysis-scope-focus]")?.focus({ preventScroll: true });
  }

  function analysisPeriodWindow(period = analysisPeriod, context = null) {
    const activePeriod = period || context?.period || analysisPeriod;
    const range = {
      startDate: context?.startDate || analysisStartDate,
      endDate: context?.endDate || analysisEndDate,
    };
    if (!range.startDate || !range.endDate) Object.assign(range, analysisPresetRange(activePeriod));
    const window = analysisDateWindow(range.startDate, range.endDate);
    return { ...window, label: { daily: "dia", weekly: "semana", monthly: "mês", yearly: "ano" }[activePeriod] || "mês" };
  }

  function analysisRowsForPeriod(storeId, period = analysisPeriod, applyProfessional = true, context = null) {
    const window = analysisPeriodWindow(period, context);
    return analysisProspectSource(context).filter((row) => row.storeId === storeId && isInWindow(row.createdAt, window) && analysisQueryMatches(row, context) && (!applyProfessional || analysisProfessionalMatches(row, context?.professionalId, context)));
  }

  function analysisOverviewMarkup(storeId, context = null) {
    const definitions = [["daily", "Dia"], ["weekly", "Semana"], ["monthly", "Mês"], ["yearly", "Ano"]];
    return `<section class="admin-store-metrics" aria-label="Resumo por período dos responsáveis selecionados">${definitions.map(([period, label]) => {
      const scopedContext = { ...(context || currentAnalysisContext()), ...analysisPresetRange(period, context?.endDate || analysisEndDate || analysisDateKey()), period };
      const rows = analysisRowsForPeriod(storeId, period, true, scopedContext);
      const returned = rows.filter((row) => Boolean(row.returnedAt)).length;
      const purchased = rows.filter((row) => Boolean(row.purchasedAt)).length;
      return `<div><strong>${rows.length}</strong><span>${label}</span><em>${returned} retornaram</em><em class="admin-purchase-count">${purchased} compraram</em></div>`;
    }).join("")}</section>`;
  }

  function analysisPeriodControlsMarkup(context = null) {
    const definitions = [["daily", "Dia"], ["weekly", "Semana"], ["monthly", "Mês"], ["yearly", "Ano"]];
    const activePeriod = context?.period || analysisPeriod;
    return `<div class="admin-period-controls" role="group" aria-label="Período rápido">${definitions.map(([period, label]) => `<button class="admin-period-button${activePeriod === period ? " is-active" : ""}" type="button" ${analysisActionAttributes(context, "set-analysis-period")} data-analysis-period="${period}" aria-pressed="${String(activePeriod === period)}">${label}</button>`).join("")}</div>`;
  }

  function analysisComparisonMarkup(storeId, rows, context = null) {
    // A conversão usa uma única coorte: registros criados no período e os
    // resultados vinculados a esses mesmos registros. Assim a taxa nunca é
    // inflada por retornos ou compras de prospecções antigas.
    const returned = rows.filter((row) => Boolean(row.returnedAt)).length;
    const purchased = rows.filter((row) => Boolean(row.purchasedAt)).length;
    return `<section class="admin-comparison" aria-label="Conversão no período"><div><strong>${rows.length}</strong><span>Prospecções</span></div><div><strong>${returned}</strong><span>Retornaram</span></div><div><strong>${purchased}</strong><span>Compraram</span></div><div><strong>${percentage(purchased, rows.length)}%</strong><span>Conversão</span></div></section>`;
  }

  function analysisProfessionalPanelMarkup(storeId, rows, context = null) {
    const grouped = new Map();
    analysisProfessionalSource(context).filter((professional) => professional.storeId === storeId).forEach((professional) => grouped.set(professional.id, { id: professional.id, name: professional.name, total: 0, returned: 0, purchased: 0, tags: new Map(), active: professional.active }));
    rows.forEach((row) => {
      const key = row.professionalId || `name:${normalize(row.professionalName || "Sem responsável")}`;
      if (!grouped.has(key)) grouped.set(key, { id: key, name: row.professionalName || "Sem responsável", total: 0, returned: 0, purchased: 0, tags: new Map(), active: true });
      const item = grouped.get(key);
      item.total += 1;
      if (row.returnedAt) item.returned += 1;
      if (row.purchasedAt) item.purchased += 1;
      (row.tagValues?.length ? row.tagValues : ["Sem campanha"]).forEach((tag) => item.tags.set(tag, (item.tags.get(tag) || 0) + 1));
    });
    const selectedProfessionalId = context?.professionalId || analysisProfessionalId;
    const items = [...grouped.values()].filter((item) => (item.active || item.total) && matchesProfessionalFilter({ professionalId: item.id, professionalName: item.name }, selectedProfessionalId)).sort((a, b) => b.total - a.total || b.returned - a.returned || a.name.localeCompare(b.name, "pt-BR"));
    return `<section class="admin-professional-performance"><div class="admin-professional-performance-header"><h4>Profissionais</h4><span>Produção e conversão</span></div><div class="admin-professional-list">${items.length ? items.map((item) => {
      const tagPreview = [...item.tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([tag, count]) => `${escapeHtml(tag)} ${count}`).join(" / ") || "Sem campanha no período";
      const selected = selectedProfessionalId === item.id;
      return `<div class="admin-professional-row${selected ? " is-selected" : ""}"><div class="admin-professional-name"><button class="admin-professional-select-button" type="button" ${analysisActionAttributes(context, "select-analysis-professional")} data-professional-id="${escapeHtml(item.id)}" aria-pressed="${selected}" aria-label="Analisar somente ${escapeHtml(item.name)}"><strong>${escapeHtml(item.name)}</strong><i class="fa-solid ${selected ? "fa-circle-check" : "fa-arrow-up-right-from-square"}" aria-hidden="true"></i></button><small>${tagPreview}</small></div><div class="admin-professional-metrics"><span><b>${item.total}</b><small>feitas</small></span><span><b>${item.returned}</b><small>vieram</small></span><span><b>${item.purchased}</b><small>compraram</small></span></div><div class="admin-professional-actions"><div class="admin-professional-rates"><span>${percentage(item.returned, item.total)}% retorno</span><span>${percentage(item.purchased, item.total)}% compra</span></div><button class="admin-professional-list-button" type="button" ${analysisActionAttributes(context, "show-professional-records")} data-professional-id="${escapeHtml(item.id)}" aria-label="Listar prospecções de ${escapeHtml(item.name)}">Listar</button></div></div>`;
    }).join("") : `<p class="admin-professional-empty">Nenhum profissional cadastrado nesta loja.</p>`}</div></section>`;
  }

  function analysisCampaignPanelMarkup(storeId, rows, context = null) {
    const grouped = new Map();
    analysisTagSource(context).filter((tag) => tag.storeId === storeId).forEach((tag) => grouped.set(normalize(tag.label), { label: tag.label, total: 0, returned: 0, purchased: 0 }));
    rows.forEach((row) => (row.tagValues?.length ? row.tagValues : ["Sem campanha"]).forEach((label) => {
      const key = normalize(label);
      if (!grouped.has(key)) grouped.set(key, { label, total: 0, returned: 0, purchased: 0 });
      const item = grouped.get(key);
      item.total += 1;
      if (row.returnedAt) item.returned += 1;
      if (row.purchasedAt) item.purchased += 1;
    }));
    const items = [...grouped.values()].sort((a, b) => b.total - a.total || b.returned - a.returned || a.label.localeCompare(b.label, "pt-BR"));
    return `<section class="admin-campaign-performance"><div class="admin-campaign-performance-header"><h4>Campanhas</h4><span>Resultado por etiqueta</span></div><div class="admin-campaign-performance-list">${items.length ? items.map((item) => `<div class="admin-campaign-performance-row"><strong>${escapeHtml(item.label)}</strong><span><b>${item.total}</b><small>feitas</small></span><span><b>${item.returned}</b><small>retornos</small></span><span><b>${item.purchased}</b><small>compras</small></span><em>${percentage(item.purchased, item.total)}%</em></div>`).join("") : `<p class="admin-professional-empty">Nenhuma campanha neste período.</p>`}</div></section>`;
  }

  function analysisTrendBuckets(period = analysisPeriod, context = null) {
    const scope = context || currentAnalysisContext();
    const window = analysisPeriodWindow(period, scope);
    const startKey = scope.startDate || analysisDateKey(window.start);
    const endKey = scope.endDate || analysisDateKey(new Date(window.end.getTime() - 1));
    const totalDays = Math.round((new Date(`${endKey}T00:00:00Z`) - new Date(`${startKey}T00:00:00Z`)) / 86400000) + 1;
    if (period === "daily" && totalDays === 1) {
      const hours = Math.ceil((window.end - window.start) / 3600000);
      return Array.from({ length: hours }, (_, index) => {
        const start = new Date(window.start.getTime() + index * 3600000);
        const end = new Date(Math.min(start.getTime() + 3600000, window.end.getTime()));
        const label = `${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(start)}h`;
        return { start, end, label, weekend: false };
      });
    }
    const monthly = period === "yearly" || totalDays > 62;
    const first = analysisLocalDate(startKey);
    const last = analysisLocalDate(endKey);
    const firstMonth = startOfMonth(first);
    const count = monthly ? (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1 : totalDays;
    return Array.from({ length: count }, (_, index) => {
      const date = monthly ? addMonths(firstMonth, index) : addDays(first, index);
      const next = monthly ? addMonths(date, 1) : addDays(date, 1);
      const start = new Date(Math.max(analysisDayStart(formatDateInput(date)).getTime(), window.start.getTime()));
      const end = new Date(Math.min(analysisDayStart(formatDateInput(next)).getTime(), window.end.getTime()));
      const label = monthly
        ? new Intl.DateTimeFormat("pt-BR", { month: "short", ...(first.getFullYear() !== last.getFullYear() ? { year: "2-digit" } : {}) }).format(date).replace(".", "")
        : period === "custom" ? new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(date) : String(date.getDate());
      return { start, end, label, weekend: date.getDay() === 0 || date.getDay() === 6 };
    });
  }

  function analysisTrendData(storeId, context = null) {
    const scope = context || currentAnalysisContext();
    const buckets = analysisTrendBuckets(scope.period, scope);
    const rows = analysisRowsForContext(scope);
    const series = [
      { key: "createdAt", label: "Prospecções", color: "#2f80ed" },
      { key: "returnedAt", label: "Vieram à loja", color: "#2fc49a" },
      { key: "purchasedAt", label: "Compraram", color: "#d48616" },
    ].map((item) => ({ ...item, values: buckets.map((bucket) => rows.filter((row) => isInWindow(row.createdAt, bucket) && (item.key === "createdAt" || Boolean(row[item.key]))).length) }));
    return { buckets, series };
  }

  function analysisTrendMarkup(storeId, context = null) {
    const activePeriod = context?.period || analysisPeriod;
    const { buckets, series } = analysisTrendData(storeId, context);
    const goal = ["weekly", "monthly"].includes(activePeriod) ? analysisSettingsFor(storeId, context).dailyGoal : 0;
    const maxValue = Math.max(1, goal, ...series.flatMap((item) => item.values));
    const width = 1080;
    const height = 320;
    const padding = { top: 34, right: 34, bottom: 54, left: 48 };
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    const x = (index) => padding.left + (buckets.length > 1 ? (plotWidth * index) / (buckets.length - 1) : plotWidth / 2);
    const y = (value) => padding.top + plotHeight - (value / maxValue) * plotHeight;
    const horizontal = Array.from({ length: 5 }, (_, index) => {
      const value = Math.round((maxValue * index) / 4);
      const yValue = y(value);
      return `<g class="admin-line-grid"><line x1="${padding.left}" y1="${yValue}" x2="${width - padding.right}" y2="${yValue}"></line><text x="8" y="${yValue + 4}">${value}</text></g>`;
    }).join("");
    const labelEvery = buckets.length > 35 ? 4 : buckets.length > 20 ? 2 : 1;
    const vertical = buckets.map((bucket, index) => `<line class="admin-line-vertical${index % labelEvery === 0 ? " is-major" : ""}" x1="${x(index)}" y1="${padding.top}" x2="${x(index)}" y2="${padding.top + plotHeight}"></line>`).join("");
    const goalLine = goal ? `<g class="admin-goal-line"><line x1="${padding.left}" y1="${y(goal)}" x2="${width - padding.right}" y2="${y(goal)}"></line><text x="${width - padding.right - 5}" y="${y(goal) - 7}">Meta ${goal}/dia</text></g>` : "";
    const paths = series.map((item) => {
      const points = item.values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
      const dots = item.values.map((value, index) => `<circle cx="${x(index)}" cy="${y(value)}" r="${value ? 3.6 : 1.5}"><title>${item.label}: ${value} em ${buckets[index].label}</title></circle>${value ? `<text class="admin-line-value" x="${x(index)}" y="${Math.max(14, y(value) - 9)}">${value}</text>` : ""}`).join("");
      return `<g class="admin-line-series" style="--series-color:${item.color}"><polyline points="${points}"></polyline>${dots}</g>`;
    }).join("");
    const labels = buckets.map((bucket, index) => index % labelEvery || (index !== 0 && index !== buckets.length - 1 && buckets.length > 35 && index % labelEvery) ? "" : `<text class="admin-line-label${bucket.weekend ? " is-weekend" : ""}" x="${x(index)}" y="${height - 18}">${escapeHtml(bucket.label)}</text>`).join("");
    const legend = series.map((item) => `<span style="--series-color:${item.color}"><i></i><b>${item.label}</b><small>Total ${item.values.reduce((sum, value) => sum + value, 0)} · pico ${Math.max(0, ...item.values)}</small></span>`).join("");
    return `<section class="admin-trend-chart is-${activePeriod}"><div class="admin-trend-heading"><div class="admin-trend-title"><strong>Evolução das prospecções</strong><span>Resultados agrupados pela data de criação da prospecção.</span></div><div class="admin-trend-legend">${legend}</div></div><svg class="admin-line-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Gráfico de desempenho no período">${vertical}${horizontal}${goalLine}${paths}<g>${labels}</g></svg></section>`;
  }

  function analysisRows(storeIds, context = null) {
    const allowed = new Set(storeIds);
    const startDate = context?.startDate ?? analysisStartDate;
    const endDate = context?.endDate ?? analysisEndDate;
    const professionalId = context?.professionalId ?? analysisProfessionalId;
    const window = analysisDateWindow(startDate, endDate);
    return analysisProspectSource(context).filter((row) => allowed.has(row.storeId) && isInWindow(row.createdAt, window) && matchesProfessionalFilter(row, professionalId) && analysisQueryMatches(row, context));
  }

  function currentAnalysisContext() {
    return {
      embedded: false,
      state: null,
      storeId: analysisStoreId,
      store: storeById(analysisStoreId),
      prospects,
      settings,
      professionals,
      tags,
      period: analysisPeriod,
      startDate: analysisStartDate,
      endDate: analysisEndDate,
      professionalId: analysisProfessionalId,
      queryFilters: analysisQueryFilters,
      filtersOpen: analysisFiltersOpen,
      calendarDate,
    };
  }

  function embeddedAnalysisContext(state) {
    return {
      embedded: true,
      state,
      storeId: state.storeId,
      store: state.store,
      prospects: state.prospects,
      settings: state.settings,
      professionals: state.professionals,
      tags: state.tags,
      period: state.period,
      startDate: state.startDate,
      endDate: state.endDate,
      professionalId: state.professionalId,
      queryFilters: state.queryFilters,
      filtersOpen: state.filtersOpen,
      calendarDate: state.calendarDate,
    };
  }

  function analysisRowsForContext(context) {
    return analysisRows([context.storeId], context);
  }

  function analysisRangeLabel(context) {
    return `${formatInputDateDisplay(context.startDate)} a ${formatInputDateDisplay(context.endDate)}`;
  }

  function analysisControlMarkup({ label, icon, control }) {
    return `<label class="prospection-analysis-filter-field"><span>${escapeHtml(label)}</span><span class="prospection-analysis-control"><i class="fa-solid ${icon}" aria-hidden="true"></i>${control}</span></label>`;
  }

  function analysisCustomQueryMarkup(context) {
    const storeField = context.embedded ? "" : analysisControlMarkup({
      label: "Cliente",
      icon: "fa-store",
      control: `<select name="storeId">${insightStoreOptions(context.storeId)}</select>`,
    });
    const formIdentity = context.embedded ? "data-embedded-prospection-analysis-filters" : 'id="prospectionAnalysisFilters"';
    const storeIds = [context.storeId];
    const filters = context.queryFilters || createAnalysisQueryFilters();
    const activeCount = Object.entries(filters).filter(([key, value]) => key === "search" ? Boolean(value) : value !== "all").length;
    const probabilityOptions = `<option value="all"${filters.probability === "all" ? " selected" : ""}>Todos os status</option>${Object.entries(PROBABILITIES).map(([value, item]) => `<option value="${value}"${filters.probability === value ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}`;
    const expanded = context.filtersOpen ?? (typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 701px)").matches : true);
    return `<details class="prospection-panel prospection-custom-query prospection-analysis-filter-panel" data-prospection-analysis-filter-panel${expanded ? " open" : ""}><summary class="prospection-analysis-filter-summary"><span><i class="fa-solid fa-sliders" aria-hidden="true"></i><strong>Período e filtros de Prospecções</strong><small>${escapeHtml(analysisRangeLabel(context))}${activeCount ? ` · ${activeCount} parâmetro${activeCount === 1 ? " ativo" : "s ativos"}` : " · responsável, busca e resultados"}</small></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary><div class="prospection-analysis-filter-content">
      ${dateShortcutsMarkup("analysis", context.startDate, context.endDate, context)}
      <form ${formIdentity} class="prospection-insight-filters prospection-analysis-query-fields${context.embedded ? " is-embedded" : ""}">
        ${storeField}
        ${analysisControlMarkup({ label: "Data inicial", icon: "fa-calendar-day", control: `<input name="startDate" type="date" value="${escapeHtml(context.startDate)}" required />` })}
        ${analysisControlMarkup({ label: "Data final", icon: "fa-calendar-check", control: `<input name="endDate" type="date" value="${escapeHtml(context.endDate)}" required />` })}
        ${analysisControlMarkup({ label: "Responsável", icon: "fa-user-tie", control: `<select name="professionalId">${professionalFilterOptions(storeIds, context.professionalId, context)}</select>` })}
        ${analysisControlMarkup({ label: "Buscar registros", icon: "fa-magnifying-glass", control: `<input name="search" type="search" value="${escapeHtml(filters.search)}" placeholder="Nome, telefone, CPF, OS ou anotação" autocomplete="off" />` })}
        ${analysisControlMarkup({ label: "Etiqueta / campanha", icon: "fa-tags", control: `<select name="tag">${analysisRecordTagOptions(context, filters.tag)}</select>` })}
        ${analysisControlMarkup({ label: "Status", icon: "fa-signal", control: `<select name="probability">${probabilityOptions}</select>` })}
        ${analysisControlMarkup({ label: "Retorno à loja", icon: "fa-store", control: `<select name="returned"><option value="all"${filters.returned === "all" ? " selected" : ""}>Todos</option><option value="yes"${filters.returned === "yes" ? " selected" : ""}>Retornou</option><option value="no"${filters.returned === "no" ? " selected" : ""}>Não retornou</option></select>` })}
        ${analysisControlMarkup({ label: "Compra", icon: "fa-bag-shopping", control: `<select name="purchased"><option value="all"${filters.purchased === "all" ? " selected" : ""}>Todas</option><option value="yes"${filters.purchased === "yes" ? " selected" : ""}>Comprou</option><option value="no"${filters.purchased === "no" ? " selected" : ""}>Não comprou</option></select>` })}
        <div class="prospection-analysis-filter-actions"><button class="prospection-button is-secondary" type="button" ${analysisActionAttributes(context, "clear-analysis-filters")}><i class="fa-solid fa-eraser" aria-hidden="true"></i>Limpar filtros</button><button class="prospection-button" type="submit"><i class="fa-solid fa-filter" aria-hidden="true"></i>Aplicar análise</button></div>
      </form>
      <p class="prospection-analysis-filter-help">Datas de criação em São Paulo, com o dia final completo. Retornos e compras são resultados dessas prospecções, mesmo que ocorram depois.</p>
    </div></details>`;
  }

  function analysisExperienceMarkup(context) {
    const rows = analysisRowsForContext(context);
    const config = analysisSettingsFor(context.storeId, context);
    const store = context.store || { id: context.storeId, name: "Cliente" };
    return `<div class="prospection-prospec-analysis${context.embedded ? " is-embedded" : ""}" style="--store-accent:${escapeHtml(config.accentColor)}">
      ${insightIdentityMarkup(store, `${analysisRangeLabel(context)} · ${rows.length} registros · meta ${config.dailyGoal}/dia`, context)}
      <section class="prospection-analysis-scope" aria-label="Escopo da análise"><div><span>Prospecções · ${escapeHtml(analysisRangeLabel(context))}</span><strong tabindex="-1" data-analysis-scope-focus>${escapeHtml(analysisProfessionalLabel(context))}</strong><small>${rows.length} registro${rows.length === 1 ? "" : "s"} no período selecionado</small></div><div class="prospection-analysis-scope-actions">${context.professionalId !== "all" ? `<button class="prospection-button is-secondary" type="button" ${analysisActionAttributes(context, "select-analysis-professional")} data-professional-id="all"><i class="fa-solid fa-users" aria-hidden="true"></i>Todos os responsáveis</button>` : ""}<button class="prospection-button is-quiet" type="button" ${analysisActionAttributes(context, "show-professional-records")} data-professional-id="${escapeHtml(context.professionalId)}"><i class="fa-solid fa-list" aria-hidden="true"></i>Localizar prospecção</button></div></section>
      ${analysisPeriodControlsMarkup(context)}
      ${analysisCustomQueryMarkup(context)}
      ${analysisComparisonMarkup(context.storeId, rows, context)}
      <div class="admin-analysis-grid"><div class="admin-professional-performance-slot">${analysisProfessionalPanelMarkup(context.storeId, rows, context)}</div><div class="admin-campaign-performance-slot">${analysisCampaignPanelMarkup(context.storeId, rows, context)}</div><div class="admin-store-chart">${analysisTrendMarkup(context.storeId, context)}</div></div>
      <details class="prospection-analysis-period-overview"><summary>Comparar dia, semana, mês e ano de ${escapeHtml(formatInputDateDisplay(context.endDate))}</summary><p class="prospection-analysis-filter-help">Comparação separada: intervalos que contêm a data final da análise.</p>${analysisOverviewMarkup(context.storeId, context)}</details>
      ${calendarMarkup(context.storeId, context)}
      <div class="prospection-analysis-footer"><button class="prospection-button is-secondary" type="button" ${analysisActionAttributes(context, "export-analysis")}><i class="fa-solid fa-file-csv" aria-hidden="true"></i>Exportar registros deste período</button></div>
    </div>`;
  }

  function createAnalysisRecordFilters(professionalId = "all") {
    return { search: "", period: "current", professionalId: professionalId || "all", tag: "all", probability: "all", returned: "all", purchased: "all" };
  }

  function analysisRecordFiltersFor(context) {
    return context.embedded ? context.state.recordFilters : analysisRecordFilters;
  }

  function setAnalysisRecordFilters(context, filters) {
    if (context.embedded) context.state.recordFilters = filters;
    else analysisRecordFilters = filters;
  }

  function setAnalysisRecordReturnFocus(context, element) {
    if (context.embedded) context.state.recordReturnFocus = element;
    else analysisRecordReturnFocus = element;
  }

  function takeAnalysisRecordReturnFocus(context) {
    const element = context.embedded ? context.state.recordReturnFocus : analysisRecordReturnFocus;
    setAnalysisRecordReturnFocus(context, null);
    return element;
  }

  function analysisRecordPeriodWindow(context, period) {
    if (period === "all") return { start: null, end: null };
    if (period === "current") return analysisPeriodWindow(context.period, context);
    const today = analysisLocalDate(analysisDateKey());
    const mapped = { today: "today", week: "week", month: "month", year: "year", lastWeek: "lastWeek", lastMonth: "lastMonth" }[period] || "month";
    const window = periodWindow(mapped, today);
    return analysisDateWindow(formatDateInput(window.start), formatDateInput(addDays(window.end, -1)));
  }

  function filteredAnalysisRecords(context, filters) {
    const window = analysisRecordPeriodWindow(context, filters.period);
    return analysisProspectSource(context).filter((row) => {
      if (row.storeId !== context.storeId || !isInWindow(row.createdAt, window)) return false;
      if (!matchesProfessionalFilter(row, filters.professionalId)) return false;
      return matchesAnalysisQueryFilters(row, filters);
    }).sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }

  function analysisRecordTagOptions(context, selectedValue) {
    const labels = new Map();
    analysisTagSource(context).filter((tag) => tag.storeId === context.storeId).forEach((tag) => labels.set(normalize(tag.label), tag.label));
    analysisProspectSource(context).filter((row) => row.storeId === context.storeId).forEach((row) => (row.tagValues || []).forEach((tag) => labels.set(normalize(tag), tag)));
    return `<option value="all"${selectedValue === "all" ? " selected" : ""}>Todas</option>${[...labels.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR")).map(([value, label]) => `<option value="${escapeHtml(value)}"${selectedValue === value ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}`;
  }

  function analysisRecordListMarkup(context, filters) {
    const rows = filteredAnalysisRecords(context, filters);
    const visibleRows = rows.slice(0, 200);
    const records = visibleRows.length ? visibleRows.map((row) => {
      const probability = PROBABILITIES[row.probability] || PROBABILITIES.blue;
      const tagsMarkup = (row.tagValues || []).slice(0, 4).map((tag) => `<span><i class="fa-solid fa-tag" aria-hidden="true"></i>${escapeHtml(tag)}</span>`).join("");
      return `<article class="prospection-analysis-record"><header><div><strong>${escapeHtml(row.name || "Sem nome")}</strong><span>${escapeHtml(row.phone || "Sem telefone")} · ${formatDateTime(row.createdAt)}</span></div><em style="--record-status:${probability.color}"><i aria-hidden="true"></i>${escapeHtml(probability.label)}</em></header><div class="prospection-analysis-record-meta"><span><i class="fa-solid fa-user-tie" aria-hidden="true"></i>${escapeHtml(row.professionalName || "Sem responsável")}</span>${row.cpf ? `<span><i class="fa-solid fa-id-card" aria-hidden="true"></i>${escapeHtml(row.cpf)}</span>` : ""}</div>${tagsMarkup ? `<div class="prospection-analysis-record-tags">${tagsMarkup}</div>` : ""}<footer><span class="${row.returnedAt ? "is-positive" : ""}"><i class="fa-solid fa-store" aria-hidden="true"></i>${row.returnedAt ? `Retornou ${formatDate(row.returnedAt)}` : "Sem retorno"}</span><span class="${row.purchasedAt ? "is-purchase" : ""}"><i class="fa-solid fa-bag-shopping" aria-hidden="true"></i>${row.purchasedAt ? `${formatCurrency(row.purchaseAmount)}${row.purchaseOrder ? ` · OS ${escapeHtml(row.purchaseOrder)}` : ""}` : "Sem compra"}</span></footer></article>`;
    }).join("") : emptyMarkup("Nenhum registro encontrado", "Ajuste ou limpe os filtros.");
    const limitNote = rows.length > visibleRows.length ? `<p class="prospection-analysis-record-limit"><i class="fa-solid fa-circle-info" aria-hidden="true"></i>Exibindo os 200 registros mais recentes de ${rows.length}.</p>` : "";
    return { rows, markup: `${records}${limitNote}` };
  }

  function analysisRecordsDialogMarkup(context, filters) {
    const result = analysisRecordListMarkup(context, filters);
    const titleId = context.embedded ? "embedded-prospection-analysis-records-title" : "prospection-analysis-records-title";
    const periodOptions = [["current", `Período da análise · ${analysisRangeLabel(context)}`], ["today", "Hoje"], ["week", "Esta semana"], ["lastWeek", "Semana passada"], ["month", "Este mês"], ["lastMonth", "Mês passado"], ["year", "Este ano"], ["all", "Todo o histórico"]];
    const probabilityOptions = `<option value="all"${filters.probability === "all" ? " selected" : ""}>Todos</option>${Object.entries(PROBABILITIES).map(([value, item]) => `<option value="${value}"${filters.probability === value ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}`;
    return `<div class="prospection-dialog-backdrop prospection-analysis-records-backdrop" data-prospection-analysis-records-dialog><section class="prospection-dialog is-wide prospection-analysis-records-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}"><header class="prospection-dialog-header"><div><p class="eyebrow">Detalhamento</p><h2 id="${titleId}">Prospecções</h2></div><button class="prospection-dialog-close" type="button" ${analysisActionAttributes(context, "close-analysis-records")} aria-label="Fechar lista"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></header><div class="prospection-dialog-body">
      <form class="prospection-analysis-record-filters" data-analysis-record-filters>
        ${analysisControlMarkup({ label: "Buscar", icon: "fa-magnifying-glass", control: `<input name="search" data-analysis-record-filter type="search" value="${escapeHtml(filters.search)}" placeholder="Nome, telefone, CPF, OS ou anotação" autocomplete="off" />` })}
        ${analysisControlMarkup({ label: "Período", icon: "fa-calendar-days", control: `<select name="period" data-analysis-record-filter>${periodOptions.map(([value, label]) => `<option value="${value}"${filters.period === value ? " selected" : ""}>${label}</option>`).join("")}</select>` })}
        ${analysisControlMarkup({ label: "Responsável", icon: "fa-user-tie", control: `<select name="professionalId" data-analysis-record-filter>${professionalFilterOptions([context.storeId], filters.professionalId, context)}</select>` })}
        ${analysisControlMarkup({ label: "Etiqueta", icon: "fa-tags", control: `<select name="tag" data-analysis-record-filter>${analysisRecordTagOptions(context, filters.tag)}</select>` })}
        ${analysisControlMarkup({ label: "Status", icon: "fa-signal", control: `<select name="probability" data-analysis-record-filter>${probabilityOptions}</select>` })}
        ${analysisControlMarkup({ label: "Retorno", icon: "fa-store", control: `<select name="returned" data-analysis-record-filter><option value="all"${filters.returned === "all" ? " selected" : ""}>Todos</option><option value="yes"${filters.returned === "yes" ? " selected" : ""}>Retornou</option><option value="no"${filters.returned === "no" ? " selected" : ""}>Não retornou</option></select>` })}
        ${analysisControlMarkup({ label: "Compra", icon: "fa-bag-shopping", control: `<select name="purchased" data-analysis-record-filter><option value="all"${filters.purchased === "all" ? " selected" : ""}>Todas</option><option value="yes"${filters.purchased === "yes" ? " selected" : ""}>Comprou</option><option value="no"${filters.purchased === "no" ? " selected" : ""}>Não comprou</option></select>` })}
        <button class="prospection-button is-secondary prospection-analysis-record-clear" type="button" ${analysisActionAttributes(context, "clear-analysis-record-filters")}><i class="fa-solid fa-eraser" aria-hidden="true"></i>Limpar</button>
      </form>
      <div class="prospection-analysis-records-summary"><strong data-analysis-record-count>${result.rows.length} registro${result.rows.length === 1 ? "" : "s"}</strong><button class="prospection-button is-secondary" type="button" ${analysisActionAttributes(context, "export-analysis-records")}><i class="fa-solid fa-file-csv" aria-hidden="true"></i>Exportar esta lista</button></div>
      <div class="prospection-analysis-records-list" data-analysis-record-results aria-live="polite">${result.markup}</div>
    </div></section></div>`;
  }

  function openAnalysisRecordsDialog(context, professionalId = "all", initialFilters = null) {
    const owner = context.embedded ? context.state.root : root;
    const filters = initialFilters || { ...createAnalysisRecordFilters(professionalId), ...(context.queryFilters || {}) };
    setAnalysisRecordReturnFocus(context, document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setAnalysisRecordFilters(context, filters);
    owner.querySelector("[data-prospection-analysis-records-dialog]")?.remove();
    owner.insertAdjacentHTML("beforeend", analysisRecordsDialogMarkup(context, filters));
    document.body.classList.add("is-modal-open");
    requestAnimationFrame(() => owner.querySelector('[data-analysis-record-filter][name="search"]')?.focus());
  }

  function closeAnalysisRecordsDialog(context) {
    const owner = context.embedded ? context.state.root : root;
    owner.querySelector("[data-prospection-analysis-records-dialog]")?.remove();
    setAnalysisRecordFilters(context, null);
    if (!document.querySelector(".prospection-dialog-backdrop")) document.body.classList.remove("is-modal-open");
    const returnFocus = takeAnalysisRecordReturnFocus(context);
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
  }

  function syncAnalysisRecordsDialog(context) {
    const filters = analysisRecordFiltersFor(context);
    if (!filters) return;
    const owner = context.embedded ? context.state.root : root;
    const result = analysisRecordListMarkup(context, filters);
    const count = owner.querySelector("[data-analysis-record-count]");
    const list = owner.querySelector("[data-analysis-record-results]");
    if (count) count.textContent = `${result.rows.length} registro${result.rows.length === 1 ? "" : "s"}`;
    if (list) list.innerHTML = result.markup;
  }

  function updateAnalysisRecordFilter(context, control) {
    const filters = analysisRecordFiltersFor(context);
    if (!filters || !Object.prototype.hasOwnProperty.call(filters, control.name)) return;
    filters[control.name] = control.value;
    if (control.name === "period" && control.value !== "current") {
      let startDate;
      let endDate;
      if (control.value === "all") {
        const keys = analysisProspectSource(context).filter((row) => row.storeId === context.storeId && row.createdAt).map((row) => analysisDateKey(row.createdAt)).sort();
        startDate = keys[0] || analysisDateKey();
        endDate = [keys[keys.length - 1] || "", analysisDateKey()].sort().pop();
      } else {
        const window = analysisRecordPeriodWindow(context, control.value);
        startDate = analysisDateKey(window.start);
        endDate = analysisDateKey(new Date(window.end.getTime() - 1));
      }
      const nextFilters = { ...filters, period: "current" };
      if (context.embedded) {
        Object.assign(context.state, { startDate, endDate, period: "custom", calendarDate: analysisLocalDate(startDate), recordFilters: null });
        renderEmbeddedProspectionContent(context.state);
      } else {
        analysisStartDate = startDate;
        analysisEndDate = endDate;
        analysisPeriod = "custom";
        calendarDate = analysisLocalDate(startDate);
        openAnalysis(context.storeId, { preserveFilters: true });
      }
      const nextContext = context.embedded ? embeddedAnalysisContext(context.state) : currentAnalysisContext();
      openAnalysisRecordsDialog(nextContext, nextFilters.professionalId, nextFilters);
      return;
    }
    syncAnalysisRecordsDialog(context);
  }

  function analysisExportRows(context, filters = null) {
    const rows = filters ? filteredAnalysisRecords(context, filters) : analysisRowsForContext(context);
    const dateTime = (value) => value ? new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(value)) : "";
    return [["Cliente", "Nome", "Responsável pela prospecção", "Criada em (São Paulo)", "Telefone", "CPF", "Status", "Etiquetas", "Retornou em (São Paulo)", "Comprou em (São Paulo)", "Valor da compra", "OS"], ...rows.map((row) => [context.store?.name || row.storeName || "Cliente", row.name, row.professionalName || "Sem responsável", dateTime(row.createdAt), row.phone, row.cpf, PROBABILITIES[row.probability]?.label || "", (row.tagValues || []).join(" | "), dateTime(row.returnedAt), dateTime(row.purchasedAt), row.purchasedAt ? Number(row.purchaseAmount || 0).toFixed(2).replace(".", ",") : "", row.purchaseOrder || ""])];
  }

  function exportAnalysis(context, filters = null) {
    const csv = analysisExportRows(context, filters).map((row) => row.map((value) => {
      let cell = String(value ?? "");
      if (/^[=+@\t\r]/.test(cell)) cell = `'${cell}`;
      return `"${cell.replace(/"/g, '""')}"`;
    }).join(";")).join("\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `prospeccoes-${context.startDate}-${context.endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    (context.embedded ? context.state.bridge : bridge).notify?.("Registros do período exportados.");
  }

  function resetAnalysisRecordFilters(context) {
    const owner = context.embedded ? context.state.root : root;
    setAnalysisRecordFilters(context, createAnalysisRecordFilters());
    const dialog = owner.querySelector("[data-prospection-analysis-records-dialog]");
    if (dialog) dialog.outerHTML = analysisRecordsDialogMarkup(context, analysisRecordFiltersFor(context));
    requestAnimationFrame(() => owner.querySelector('[data-analysis-record-filter][name="search"]')?.focus());
  }

  function openAnalysis(requestedStoreId, { preserveFilters = false } = {}) {
    initializeInsightDates();
    analysisStoreId = insightScopeStoreId(bridge.profile.role === "store" ? bridge.profile.storeId : requestedStoreId || selectedStoreId || analysisStoreId);
    if (!analysisStoreId) {
      bridge.notify("Libere Prospecções para um cliente antes de abrir a análise.", "error");
      return;
    }
    if (!preserveFilters) {
      const today = analysisLocalDate(analysisDateKey());
      analysisProfessionalId = "all";
      analysisQueryFilters = createAnalysisQueryFilters();
      analysisFiltersOpen = null;
      analysisPeriod = "monthly";
      analysisStartDate = formatDateInput(startOfMonth(today));
      analysisEndDate = formatDateInput(today);
      calendarDate = today;
    }
    const selectedStore = storeById(analysisStoreId);
    const title = selectedStore?.name || bridge.profile.storeName || "Minha empresa";
    const context = currentAnalysisContext();
    openDialog(dialogShell({
      eyebrow: "Inteligência de prospecção",
      title,
      wide: true,
      body: analysisExperienceMarkup(context),
    }));
  }

  function bonusRows(storeIds) {
    const allowed = new Set(storeIds);
    const window = bonusDateWindow();
    return bonusPurchases.filter((row) => allowed.has(row.storeId) && row.purchasedAt && isInWindow(row.purchasedAt, window) && matchesProfessionalFilter(row, bonusProfessionalId));
  }

  function bonusEventRows(storeIds, dateField) {
    const allowed = new Set(storeIds);
    const window = bonusDateWindow();
    return prospects.filter((row) => allowed.has(row.storeId) && isInWindow(row[dateField], window) && matchesProfessionalFilter(row, bonusProfessionalId));
  }

  function bonusDateWindow() {
    return {
      start: bonusStartDate ? analysisDayStart(bonusStartDate) : null,
      end: bonusEndDate ? analysisDayStart(formatDateInput(addDays(analysisLocalDate(bonusEndDate), 1))) : null,
    };
  }

  function bonusInsightKpisMarkup(createdRows, returnedRows, purchaseRows) {
    const purchasedRows = purchaseRows.filter((row) => row.purchasedAt);
    const eligibleRows = purchasedRows.filter(isBonusEligible);
    const revenue = purchasedRows.reduce((sum, row) => sum + row.purchaseAmount, 0);
    const ticket = purchasedRows.length ? revenue / purchasedRows.length : 0;
    const definitions = [
      ["fa-phone", "Prospecções", createdRows.length, "Criadas no período"],
      ["fa-store", "Retornaram", returnedRows.length, "Retornos no período"],
      ["fa-bag-shopping", "Compraram", purchasedRows.length, "Compras no período"],
      ["fa-sack-dollar", "Faturamento", formatCurrency(revenue), `${formatCurrency(ticket)} de ticket médio`],
      ["fa-gift", "Bonificação", formatCurrency(bonusFor(eligibleRows)), `${eligibleRows.length} compras válidas`],
    ];
    return `<section class="prospection-insight-kpis">${definitions.map(([icon, label, value, helper]) => `<article><i class="fa-solid ${icon}"></i><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(helper)}</small></article>`).join("")}</section>`;
  }

  function bonusProfessionalPerformanceMarkup(createdRows, returnedRows, purchaseRows) {
    const grouped = new Map();
    const ensure = (row) => {
      const key = JSON.stringify([row.storeId, row.professionalId ? ["id", row.professionalId] : ["name", row.professionalName || "Sem responsável"]]);
      if (!grouped.has(key)) grouped.set(key, { name: row.professionalName || "Sem responsável", storeName: row.storeName || storeById(row.storeId)?.name || "Cliente", total: 0, returned: 0, purchased: 0, revenue: 0, bonus: 0 });
      return grouped.get(key);
    };
    createdRows.forEach((row) => {
      const item = ensure(row);
      item.total += 1;
    });
    returnedRows.forEach((row) => {
      const item = ensure(row);
      item.returned += 1;
    });
    purchaseRows.forEach((row) => {
      const item = ensure(row);
      item.purchased += 1;
      item.revenue += row.purchaseAmount;
      if (isBonusEligible(row)) item.bonus += Number(row.bonusAwardedAmount ?? row.bonusAmount ?? settingsFor(row.storeId).bonusAmount);
    });
    const entries = [...grouped.values()].sort((a, b) => b.bonus - a.bonus || b.purchased - a.purchased || b.revenue - a.revenue);
    if (!entries.length) return emptyMarkup("Nenhum responsável no período", "As atividades e compras aparecerão aqui após os primeiros registros.");
    return `<div class="prospection-performance-table" role="table"><div class="prospection-performance-head" role="row"><span>Responsável pela prospecção</span><span>Feitas</span><span>Retornaram</span><span>Compras das prospecções</span><span>Faturamento</span><span>Bônus</span></div>${entries.map((row, index) => `<div class="prospection-performance-row" role="row"><span><b>${index + 1}</b><strong>${escapeHtml(row.name)}${bonusStoreId === BONUS_ALL_STORES ? `<small>${escapeHtml(row.storeName)}</small>` : ""}</strong></span><span>${row.total}<small>no período</small></span><span>${row.returned}<small>no período</small></span><span>${row.purchased}<small>no período</small></span><span>${formatCurrency(row.revenue)}</span><span class="is-bonus">${formatCurrency(row.bonus)}</span></div>`).join("")}</div>`;
  }

  function bonusPurchaseListMarkup(rows) {
    if (!rows.length) return emptyMarkup("Nenhuma compra encontrada", "Ajuste o período ou registre as compras realizadas pelos clientes prospectados.");
    return `<div class="prospection-bonus-records">${rows.sort((a, b) => new Date(b.purchasedAt) - new Date(a.purchasedAt)).map((row) => {
      const eligible = isBonusEligible(row);
      const minimum = Number(row.bonusMinimum ?? settingsFor(row.storeId).bonusMinimum);
      const awarded = Number(row.bonusAwardedAmount ?? row.bonusAmount ?? settingsFor(row.storeId).bonusAmount);
      const source = prospects.find((item) => item.id === row.id && item.storeId === row.storeId);
      const eventDate = (value) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(new Date(value));
      const reason = eligible ? "Compra válida" : row.bonusStatus === "missing_professional" ? "Prospecção sem responsável" : row.purchaseAmount < minimum ? "Abaixo do mínimo" : "Compra não elegível";
      return `<article class="prospection-bonus-record${eligible ? " is-eligible" : ""}"><div><span>${escapeHtml(row.storeName)}</span><strong>${escapeHtml(row.name)}</strong><small>Responsável pela prospecção: ${escapeHtml(row.professionalName || "Sem responsável")}</small>${source?.createdAt ? `<small>Prospecção criada em ${eventDate(source.createdAt)}</small>` : ""}<small>Compra em ${eventDate(row.purchasedAt)}</small></div><div><span>OS</span><strong>${escapeHtml(row.purchaseOrder || "—")}</strong></div><div><span>Faturamento</span><strong>${formatCurrency(row.purchaseAmount)}</strong><small>Mínimo ${formatCurrency(minimum)}</small></div><div><span>Bonificação</span><strong>${eligible ? formatCurrency(awarded) : "Não elegível"}</strong><small>${reason}</small></div></article>`;
    }).join("")}</div>`;
  }

  function bonusScopeStoreId(requestedStoreId = "") {
    if (bridge.profile.role === "store") return bridge.profile.storeId;
    if (requestedStoreId === BONUS_ALL_STORES) return BONUS_ALL_STORES;
    if (requestedStoreId && isLicensedStore(requestedStoreId)) return requestedStoreId;
    if (selectedStoreId && isLicensedStore(selectedStoreId)) return selectedStoreId;
    return BONUS_ALL_STORES;
  }

  function bonusScopeStoreIds(scopeId = bonusStoreId) {
    if (scopeId === BONUS_ALL_STORES) return licensedScopedStores().map((store) => store.id);
    return scopeId && isLicensedStore(scopeId) ? [scopeId] : [];
  }

  function bonusStoreOptions(selectedValue = BONUS_ALL_STORES) {
    if (bridge.profile.role === "store") return `<option value="${escapeHtml(bridge.profile.storeId)}">${escapeHtml(storeById(bridge.profile.storeId)?.name || "Minha empresa")}</option>`;
    return `<option value="${BONUS_ALL_STORES}"${selectedValue === BONUS_ALL_STORES ? " selected" : ""}>Todos os clientes da carteira</option>${licensedScopedStores().map((store) => `<option value="${escapeHtml(store.id)}"${selectedValue === store.id ? " selected" : ""}>${escapeHtml(store.name)}</option>`).join("")}`;
  }

  function bonusIdentityMarkup(storeIds) {
    if (bonusStoreId !== BONUS_ALL_STORES) {
      return insightIdentityMarkup(storeById(bonusStoreId), `${formatInputDateDisplay(bonusStartDate)} a ${formatInputDateDisplay(bonusEndDate)} · faturamento e OS desta loja`);
    }
    return `<section class="prospection-insight-identity"><div class="prospection-account-identity"><span class="prospection-account-icon" aria-hidden="true"><i class="fa-solid fa-building"></i></span><div><small>Carteira consolidada</small><strong>Todos os clientes da agência</strong><span>${storeIds.length} cliente${storeIds.length === 1 ? "" : "s"} · ${formatInputDateDisplay(bonusStartDate)} a ${formatInputDateDisplay(bonusEndDate)}</span></div></div><span class="prospection-scope-lock"><i class="fa-solid fa-shield-halved"></i>Escopo autorizado</span></section>`;
  }

  async function openBonus(requestedStoreId) {
    initializeInsightDates();
    const previousStoreId = bonusStoreId;
    bonusStoreId = bonusScopeStoreId(bridge.profile.role === "store" ? bridge.profile.storeId : requestedStoreId || selectedStoreId || bonusStoreId);
    const storeIds = bonusScopeStoreIds(bonusStoreId);
    if (!storeIds.length) {
      bridge.notify("Libere Prospecções para um cliente antes de abrir as bonificações.", "error");
      return;
    }
    if (previousStoreId && previousStoreId !== bonusStoreId) bonusProfessionalId = "all";
    const request = ++bonusRequest;
    const requestBridge = bridge;
    const profileKey = (value) => JSON.stringify([value?.profile?.id, value?.profile?.role, value?.profile?.storeId || value?.profile?.store_id, value?.profile?.sessionToken || value?.profile?.session_token, value?.initialAgencyId, selectedAgencyId]);
    const requestProfile = profileKey(requestBridge);
    const requestScope = { storeId: bonusStoreId, startDate: bonusStartDate, endDate: bonusEndDate, professionalId: bonusProfessionalId };
    const isCurrentRequest = () => active && request === bonusRequest && bridge === requestBridge
      && profileKey(bridge) === requestProfile && bonusStoreId === requestScope.storeId
      && bonusStartDate === requestScope.startDate && bonusEndDate === requestScope.endDate
      && bonusProfessionalId === requestScope.professionalId
      && JSON.stringify(bonusScopeStoreIds(bonusStoreId).slice().sort()) === JSON.stringify(storeIds.slice().sort());
    openDialog(dialogShell({
      eyebrow: "Remuneração variável",
      title: "Carregando bonificações",
      wide: true,
      body: `<div class="prospection-loading-card" role="status"><span class="prospection-loading-icon"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i></span><div><h2>Conferindo compras e responsáveis</h2><span>Aplicando período e escopo da carteira.</span></div></div>`,
    }));
    try {
      const [purchaseRows, prospectRows] = await Promise.all([
        requestBridge.rpc("lc_list_prospection_bonus_purchases", {
          p_start_date: requestScope.startDate || null,
          p_end_date: requestScope.endDate || null,
          p_store_id: requestScope.storeId === BONUS_ALL_STORES ? null : requestScope.storeId,
        }),
        requestBridge.rpc("lc_list_prospections"),
      ]);
      if (!isCurrentRequest()) return;
      if (!Array.isArray(purchaseRows) || !Array.isArray(prospectRows)
        || purchaseRows.some((row) => !row || !(row.prospection_id || row.id) || !row.store_id || !row.purchased_at)
        || prospectRows.some((row) => !row || !row.id || !row.store_id || !row.created_at)) {
        throw new Error("A conferência retornou dados incompletos. Tente carregar novamente.");
      }
      const nextPurchases = purchaseRows.map(mapBonusPurchase);
      const nextProspects = prospectRows.map(mapProspect);
      if (!isCurrentRequest()) return;
      bonusPurchases = nextPurchases;
      prospects = nextProspects;
    } catch (error) {
      if (!isCurrentRequest()) return;
      const message = readableError(error);
      openDialog(dialogShell({ eyebrow: "Conferência de bonificações", title: "Não foi possível atualizar as bonificações", wide: true,
        body: `<div class="prospection-error-card" role="alert"><div><strong>A conferência completa não foi carregada.</strong><span>${escapeHtml(message)}</span><button class="prospection-button is-secondary" type="button" data-prospection-action="retry-bonus"><i class="fa-solid fa-rotate" aria-hidden="true"></i>Tentar novamente</button></div></div>` }));
      requestBridge.notify(message, "error");
      return;
    }
    const rows = bonusRows(storeIds);
    const createdRows = bonusEventRows(storeIds, "createdAt");
    const returnedRows = bonusEventRows(storeIds, "returnedAt");
    const titleStore = bonusStoreId === BONUS_ALL_STORES ? null : storeById(bonusStoreId);
    openDialog(dialogShell({
      eyebrow: "Remuneração variável",
      title: titleStore ? `Bonificações · ${titleStore.name}` : "Bonificações da carteira",
      wide: true,
      body: `${bonusIdentityMarkup(storeIds)}
      ${dateShortcutsMarkup("bonus", bonusStartDate, bonusEndDate)}
      <form id="prospectionBonusFilters" class="prospection-insight-filters prospection-bonus-filters">
        <label>Cliente<select name="storeId">${bonusStoreOptions(bonusStoreId)}</select></label>
        <label>Data inicial<input name="startDate" type="date" value="${escapeHtml(bonusStartDate)}" /></label>
        <label>Data final<input name="endDate" type="date" value="${escapeHtml(bonusEndDate)}" /></label>
        <label>Responsável pela prospecção<select name="professionalId">${professionalFilterOptions(storeIds, bonusProfessionalId, { professionals, prospects: [...prospects, ...bonusPurchases] })}</select></label>
        <button class="prospection-button" type="submit"><i class="fa-solid fa-filter"></i>Aplicar período</button>
      </form>
      ${bonusInsightKpisMarkup(createdRows, returnedRows, rows)}
      <article class="prospection-panel"><div class="prospection-panel-heading"><div><p class="eyebrow">Pagamento da equipe</p><h3>Bonificação por responsável pela prospecção</h3><span>Feitas usam a data de criação; retornos e compras usam a data em que ocorreram, em São Paulo. Uma compra pode vir de uma prospecção antiga.</span></div></div>${bonusProfessionalPerformanceMarkup(createdRows, returnedRows, rows)}</article>
      <article class="prospection-panel"><div class="prospection-panel-heading"><div><p class="eyebrow">Conferência</p><h3>Compras das prospecções, faturamento e OS</h3><span>Compras atribuídas à prospecção; o atendente da venda pode ser outro profissional.</span></div></div>${bonusPurchaseListMarkup(rows)}</article>`,
    }));
  }

  function configurationStoreIds(requestedStoreId = "") {
    if (requestedStoreId) return isLicensedStore(requestedStoreId) ? [requestedStoreId] : [];
    return licensedScopedStores().map((store) => store.id);
  }

  function isPersistedConfigurationId(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
  }

  function createConfigurationClientKey(prefix) {
    if (window.crypto?.randomUUID) return `${prefix}:${window.crypto.randomUUID()}`;
    return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function buildConfigurationPayload(draft) {
    const numberValue = (value) => value === "" || value === null || value === undefined ? Number.NaN : Number(value);
    const categoriesWithPending = [...draft.categories];
    if (String(draft.pendingCategoryName || "").trim()) {
      categoriesWithPending.push({
        id: draft.pendingCategoryClientKey,
        clientKey: draft.pendingCategoryClientKey,
        name: draft.pendingCategoryName,
        tags: [],
      });
    }
    return {
      schema_version: 1,
      base_revision: draft.baseRevision,
      settings: {
        daily_goal: numberValue(draft.settings.dailyGoal),
        bonus_minimum: numberValue(draft.settings.bonusMinimum),
        bonus_amount: numberValue(draft.settings.bonusAmount),
        bonus_payment_weekday: numberValue(draft.settings.bonusPaymentWeekday),
        accent_color: String(draft.settings.accentColor || DEFAULT_SETTINGS.accentColor).toLowerCase(),
        logo_background_color: String(draft.settings.logoBackgroundColor || DEFAULT_SETTINGS.logoBackgroundColor).toLowerCase(),
      },
      categories: categoriesWithPending.map((category, categoryIndex) => ({
        id: isPersistedConfigurationId(category.id) ? category.id : null,
        client_key: category.clientKey || category.id,
        name: String(category.name || "").trim(),
        sort_order: (categoryIndex + 1) * 10,
        tags: [
          ...category.tags,
          ...(String(category.pendingTagName || "").trim() ? [{
            id: category.pendingTagClientKey,
            clientKey: category.pendingTagClientKey,
            label: category.pendingTagName,
          }] : []),
        ].map((tag, tagIndex) => ({
          id: isPersistedConfigurationId(tag.id) ? tag.id : null,
          client_key: tag.clientKey || tag.id,
          label: String(tag.label || "").trim(),
          sort_order: (tagIndex + 1) * 10,
        })),
      })),
      professionals: [
        ...draft.professionals,
        ...(String(draft.pendingProfessionalName || "").trim() ? [{
          id: draft.pendingProfessionalClientKey,
          clientKey: draft.pendingProfessionalClientKey,
          name: draft.pendingProfessionalName,
          active: true,
        }] : []),
      ].map((professional) => ({
        id: isPersistedConfigurationId(professional.id) ? professional.id : null,
        client_key: professional.clientKey || professional.id,
        name: String(professional.name || "").trim(),
        is_active: professional.active !== false,
      })),
      deleted_category_ids: [...draft.deletedCategoryIds],
      deleted_tag_ids: [...draft.deletedTagIds],
      deleted_professional_ids: [...draft.deletedProfessionalIds],
    };
  }

  function createConfigurationDraft(storeId) {
    const config = settingsFor(storeId);
    const draft = {
      storeId,
      baseRevision: config.revision || "",
      settings: { ...config },
      categories: categoriesFor(storeId).map((category) => ({
        ...category,
        clientKey: `category:${category.id}`,
        tags: tagsFor(storeId)
          .filter((tag) => tag.categoryId === category.id)
          .map((tag) => ({ ...tag, clientKey: `tag:${tag.id}` })),
        pendingTagName: "",
        pendingTagClientKey: createConfigurationClientKey("tag"),
      })),
      professionals: professionalsFor(storeId, true)
        .map((professional) => ({ ...professional, clientKey: `professional:${professional.id}` })),
      deletedCategoryIds: [],
      deletedTagIds: [],
      deletedProfessionalIds: [],
      removedProfessionals: [],
      pendingCategoryName: "",
      pendingCategoryClientKey: createConfigurationClientKey("category"),
      pendingProfessionalName: "",
      pendingProfessionalClientKey: createConfigurationClientKey("professional"),
      dirty: false,
      baseline: "",
    };
    draft.baseline = JSON.stringify(buildConfigurationPayload(draft));
    return draft;
  }

  function configurationDraftFor(storeId) {
    return configurationSession?.drafts.get(storeId) || null;
  }

  function syncConfigurationDirty(draft) {
    if (!draft) return false;
    draft.dirty = JSON.stringify(buildConfigurationPayload(draft)) !== draft.baseline;
    const row = root.querySelector(`[data-config-store="${CSS.escape(draft.storeId)}"]`);
    if (!row) return draft.dirty;
    const isLocked = Boolean(configurationSession?.saving || configurationSession?.recoveryRequired);
    row.classList.toggle("has-unsaved-changes", draft.dirty);
    row.setAttribute("aria-busy", isLocked ? "true" : "false");
    row.inert = isLocked;
    const saveButton = row.querySelector('[data-prospection-action="save-configuration"]');
    if (saveButton) {
      saveButton.disabled = !draft.dirty || isLocked;
      saveButton.classList.toggle("is-loading", Boolean(configurationSession?.saving));
      saveButton.innerHTML = configurationSession?.saving
        ? '<i class="fa-solid fa-circle-notch fa-spin"></i>Salvando…'
        : '<i class="fa-solid fa-check"></i>Salvar alterações';
    }
    const status = row.querySelector("[data-config-save-status]");
    if (status) {
      status.classList.toggle("is-dirty", draft.dirty);
      status.innerHTML = configurationSession?.recoveryRequired
        ? '<i class="fa-solid fa-cloud-arrow-down"></i><span><strong>Dados salvos</strong><small>Feche e reabra para carregar a versão atual.</small></span>'
        : draft.dirty
        ? '<i class="fa-solid fa-circle-exclamation"></i><span><strong>Alterações não salvas</strong><small>Revise e salve tudo de uma vez.</small></span>'
        : '<i class="fa-solid fa-circle-check"></i><span><strong>Tudo salvo</strong><small>A configuração está sincronizada.</small></span>';
    }
    const dialogClose = root.querySelector("[data-prospection-configuration-dialog] .prospection-dialog-close");
    if (dialogClose) dialogClose.disabled = Boolean(configurationSession?.saving);
    return draft.dirty;
  }

  function setConfigurationSavingState(isSaving) {
    if (!configurationSession) return;
    configurationSession.saving = Boolean(isSaving);
    configurationSession.drafts.forEach((draft) => syncConfigurationDirty(draft));
    const unsavedDialog = root.querySelector(".prospection-unsaved-dialog");
    if (unsavedDialog) {
      unsavedDialog.setAttribute("aria-busy", isSaving ? "true" : "false");
      unsavedDialog.querySelectorAll("button").forEach((button) => { button.disabled = Boolean(isSaving); });
    }
  }

  function hasUnsavedConfiguration() {
    return Boolean(configurationSession && [...configurationSession.drafts.values()].some((draft) => draft.dirty));
  }

  function configurationDialogMarkup(storesToConfigure, requestedStoreId) {
    const body = storesToConfigure.length
      ? `<div class="prospection-config-list">${storesToConfigure.map(configurationRowMarkup).join("")}</div>`
      : emptyMarkup("Nenhum cliente com Prospecções", "Libere uma licença para o cliente no módulo Leads antes de configurar categorias e equipe.");
    return `<div class="analysis-overlay prospection-dialog-backdrop" data-prospection-configuration-dialog><section class="admin-settings-panel" role="dialog" aria-modal="true" aria-labelledby="prospection-settings-title"><div class="admin-settings-header"><div><p class="eyebrow">${bridge.profile.role === "technician" ? "Configuração da Agência" : "Personalização"}</p><h2 id="prospection-settings-title">${requestedStoreId ? "Configurar cliente" : "Configurar clientes"}</h2></div><button class="icon-button prospection-dialog-close" type="button" data-prospection-action="close-dialog" aria-label="Fechar configurações">&#215;</button></div>${body}</section></div>`;
  }

  function renderConfigurationDialog({ preserveSession = false } = {}) {
    if (!configurationSession) return;
    const storesToConfigure = configurationSession.storeIds.map(storeById).filter(Boolean);
    const previousPanel = root.querySelector("[data-prospection-configuration-dialog] .admin-settings-panel");
    const previousScroll = previousPanel?.scrollTop ?? configurationSession.scrollTop ?? 0;
    configurationSession.scrollTop = previousScroll;
    if (!preserveSession) forceCloseDialogs({ preserveConfiguration: true });
    else root.querySelector("[data-prospection-configuration-dialog]")?.remove();
    root.insertAdjacentHTML("beforeend", configurationDialogMarkup(storesToConfigure, configurationSession.requestedStoreId));
    document.body.classList.add("is-modal-open");
    requestAnimationFrame(() => {
      const panel = root.querySelector("[data-prospection-configuration-dialog] .admin-settings-panel");
      if (panel) panel.scrollTop = previousScroll;
      configurationSession?.drafts.forEach((draft) => syncConfigurationDirty(draft));
      if (!preserveSession) root.querySelector(".prospection-dialog-close")?.focus();
    });
  }

  function showUnsavedConfigurationDialog() {
    if (root.querySelector(".prospection-unsaved-backdrop")) return;
    const configurationDialog = root.querySelector("[data-prospection-configuration-dialog] .admin-settings-panel");
    if (configurationDialog) configurationDialog.inert = true;
    root.insertAdjacentHTML("beforeend", `<div class="prospection-unsaved-backdrop"><section class="prospection-unsaved-dialog" role="alertdialog" aria-modal="true" aria-labelledby="prospection-unsaved-title" aria-describedby="prospection-unsaved-description"><span class="prospection-unsaved-icon"><i class="fa-solid fa-pen-to-square"></i></span><div class="prospection-unsaved-copy"><p class="eyebrow">Alterações pendentes</p><h3 id="prospection-unsaved-title">Salvar antes de sair?</h3><p id="prospection-unsaved-description">Você alterou esta configuração. Escolha se deseja salvar tudo agora ou sair sem aplicar as mudanças.</p></div><div class="prospection-unsaved-actions"><button class="secondary-button" type="button" data-prospection-action="cancel-configuration-exit">Continuar editando</button><button class="secondary-button is-danger" type="button" data-prospection-action="discard-configuration-exit">Sair sem salvar</button><button class="primary-button" type="button" data-prospection-action="save-configuration-exit"><i class="fa-solid fa-check"></i>Salvar e sair</button></div></section></div>`);
    requestAnimationFrame(() => root.querySelector('[data-prospection-action="save-configuration-exit"]')?.focus());
  }

  function requestConfigurationTransition(run = null) {
    if (configurationSession?.saving) {
      bridge.notify("Aguarde o salvamento terminar.");
      return true;
    }
    if (pendingConfigurationTransition) return true;
    if (!hasUnsavedConfiguration()) {
      if (run) run();
      return false;
    }
    pendingConfigurationTransition = { run, returnFocus: document.activeElement };
    showUnsavedConfigurationDialog();
    return true;
  }

  function requestDeactivate() {
    if (configurationSession?.saving) {
      bridge.notify("Aguarde o salvamento terminar.");
      return Promise.resolve(false);
    }
    if (pendingConfigurationTransition) return Promise.resolve(false);
    if (!active || !hasUnsavedConfiguration()) return Promise.resolve(true);
    return new Promise((resolve) => {
      pendingConfigurationTransition = { resolve, returnFocus: document.activeElement };
      showUnsavedConfigurationDialog();
    });
  }

  function finishConfigurationTransition(allow) {
    const transition = pendingConfigurationTransition;
    pendingConfigurationTransition = null;
    root.querySelector(".prospection-unsaved-backdrop")?.remove();
    const configurationDialog = root.querySelector("[data-prospection-configuration-dialog] .admin-settings-panel");
    if (configurationDialog) configurationDialog.inert = false;
    if (!transition) return;
    if (transition.resolve) transition.resolve(Boolean(allow));
    if (allow && transition.run) transition.run();
    if (!allow && transition.returnFocus instanceof HTMLElement) transition.returnFocus.focus();
  }

  async function openConfiguration(requestedStoreId = "", { preserveSession = false } = {}) {
    if (configurationNeedsRefresh) {
      try {
        await loadData();
        configurationNeedsRefresh = false;
      } catch (error) {
        bridge.notify(`Não foi possível recarregar a configuração: ${readableError(error)}`, "error");
        return;
      }
    }
    const storeIds = configurationStoreIds(requestedStoreId);
    if (!preserveSession || !configurationSession) {
      configurationSession = {
        requestedStoreId,
        storeIds,
        drafts: new Map(storeIds.map((storeId) => [storeId, createConfigurationDraft(storeId)])),
        saving: false,
        recoveryRequired: false,
        scrollTop: 0,
      };
    }
    renderConfigurationDialog({ preserveSession });
  }

  async function openClientConfiguration(storeId = "") {
    if (!active || !bridge || !root.isConnected || !["admin", "technician"].includes(bridge.profile?.role)) return false;
    const requestedStoreId = String(storeId || selectedStoreId || "");
    if (!requestedStoreId) return false;
    const allowedStoreIds = new Set(licensedScopedStores().map((store) => store.id));
    if (!allowedStoreIds.has(requestedStoreId)) return false;
    await openConfiguration(requestedStoreId);
    return Boolean(root.querySelector("[data-prospection-configuration-dialog]"));
  }

  function canImportProspectionBackup() {
    return Boolean(bridge && ["admin", "technician"].includes(bridge.profile.role));
  }

  function summarizeBackupPayload(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("O arquivo não contém um objeto JSON válido.");
    if (payload.format !== "prospec-backup" || Number(payload.schema_version) !== 1) throw new Error("Use um backup do Prospec no formato versão 1.");
    if (payload.integrity && payload.integrity.import_ready === false) throw new Error("Este backup informa que não está pronto para importação.");
    const sourceStores = payload?.data?.stores;
    if (!Array.isArray(sourceStores) || sourceStores.length !== 1) throw new Error("O backup deve conter exatamente uma loja de origem.");
    const source = sourceStores[0] || {};
    if (!Array.isArray(source.prospects) || !Array.isArray(source.professionals) || !Array.isArray(source.tags)) {
      throw new Error("O backup não possui listas válidas de prospecções, profissionais e etiquetas.");
    }
    const historicalTags = new Set(source.tags.map((tag) => String(tag?.label || "").trim()).filter(Boolean));
    source.prospects.forEach((prospect) => {
      if (Array.isArray(prospect?.tags)) prospect.tags.forEach((tag) => historicalTags.add(String(tag || "").trim()));
    });
    return {
      prospects: source.prospects.length,
      professionals: source.professionals.length,
      tags: [...historicalTags].filter(Boolean).length,
      returns: source.prospects.filter((row) => row?.returned_at).length,
      purchases: source.prospects.filter((row) => row?.purchased_at).length,
      missingNames: source.prospects.filter((row) => !String(row?.name || "").trim()).length,
      exportedAt: payload.exported_at || null,
    };
  }

  function importMetricMarkup(icon, value, label) {
    return `<article><i class="fa-solid ${icon}"></i><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></article>`;
  }

  function importTargetMarkup(store) {
    const config = settingsFor(store.id);
    return `<div class="prospection-import-target" style="--account-color:${escapeHtml(config.accentColor)}">
      <div class="prospection-account-identity">${accountVisual(store.avatarUrl || "", store.name, "fa-store", config.logoBackgroundColor)}<div><small>Destino protegido</small><strong>${escapeHtml(store.name)}</strong><span>Nome, login, logo e acesso não serão alterados.</span></div></div>
      <span class="prospection-scope-lock"><i class="fa-solid fa-lock"></i>Dados isolados nesta loja</span>
    </div>`;
  }

  function importFileCardMarkup(draft) {
    const hasFile = Boolean(draft?.fileName);
    const statusLabel = draft?.status === "validating"
      ? "Validando no banco…"
      : draft?.status === "importing"
        ? "Importando com segurança…"
        : draft?.validation
          ? "Arquivo validado"
          : "Selecionar backup";
    return `<label class="prospection-import-dropzone${hasFile ? " has-file" : ""}${draft?.status === "validating" || draft?.status === "importing" ? " is-loading" : ""}" for="prospectionBackupFile">
      <input id="prospectionBackupFile" type="file" accept=".json,application/json" data-prospection-import-file data-store-id="${escapeHtml(draft?.storeId || "")}" />
      <span class="prospection-import-file-icon"><i class="fa-solid ${hasFile ? "fa-file-circle-check" : "fa-cloud-arrow-up"}"></i></span>
      <span class="prospection-import-file-copy"><strong>${hasFile ? escapeHtml(draft.fileName) : "Escolha o arquivo JSON"}</strong><small>${hasFile ? `${escapeHtml(formatFileSize(draft.fileSize))} · ${escapeHtml(statusLabel)}` : "Arraste ou clique para selecionar · máximo de 10 MB"}</small></span>
      <span class="secondary-button">${hasFile ? "Trocar arquivo" : "Procurar"}</span>
    </label>`;
  }

  function formatFileSize(size) {
    const bytes = Number(size || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
  }

  function importPreviewMarkup(draft) {
    if (!draft?.validation) {
      const message = draft?.error
        ? `<div class="prospection-import-alert is-error"><i class="fa-solid fa-circle-exclamation"></i><span>${escapeHtml(draft.error)}</span></div>`
        : `<div class="prospection-import-empty"><i class="fa-solid fa-shield-halved"></i><div><strong>Importação segura e sem duplicação</strong><span>O arquivo é validado antes de qualquer gravação. Dados atuais permanecem e um reenvio do mesmo backup não cria cópias.</span></div></div>`;
      return `${message}<p class="prospection-form-message" data-dialog-message></p>`;
    }

    const result = normalizeRpcObject(draft.validation);
    const counts = result.counts || {};
    const prospectCounts = counts.prospects || {};
    const professionalCounts = counts.professionals || {};
    const tagCounts = counts.tags || {};
    const outcomes = counts.outcomes || {};
    const normalized = counts.normalized || {};
    const settingsPreview = result.settings || {};
    const alreadyImported = result.already_imported === true;
    const warnings = Object.values(result.warnings || {}).filter(Boolean);
    return `<div class="prospection-import-validation-bar${alreadyImported ? " is-repeated" : ""}"><i class="fa-solid ${alreadyImported ? "fa-clock-rotate-left" : "fa-shield-circle-check"}"></i><div><strong>${alreadyImported ? "Este arquivo já foi importado" : "Pronto para importar"}</strong><span>${alreadyImported ? "A confirmação apenas confere o lote existente; nenhuma prospecção será duplicada." : "Formato, escopo, datas e vínculos foram validados pelo banco."}</span></div></div>
      ${draft.error ? `<div class="prospection-import-alert is-error"><i class="fa-solid fa-circle-exclamation"></i><span>${escapeHtml(draft.error)}</span></div>` : ""}
      <div class="prospection-import-metrics">
        ${importMetricMarkup("fa-address-card", prospectCounts.eligible ?? prospectCounts.total ?? draft.localSummary?.prospects ?? 0, "Prospecções")}
        ${importMetricMarkup("fa-user-group", professionalCounts.total ?? draft.localSummary?.professionals ?? 0, "Profissionais")}
        ${importMetricMarkup("fa-tags", tagCounts.total ?? draft.localSummary?.tags ?? 0, "Etiquetas")}
        ${importMetricMarkup("fa-store", outcomes.returns ?? draft.localSummary?.returns ?? 0, "Retornos")}
        ${importMetricMarkup("fa-bag-shopping", outcomes.purchases ?? draft.localSummary?.purchases ?? 0, "Compras")}
      </div>
      <div class="prospection-import-details">
        <div><span>Meta diária</span><strong>${escapeHtml(settingsPreview.daily_goal ?? "—")}</strong></div>
        <div><span>Compra mínima</span><strong>${settingsPreview.bonus_minimum == null ? "—" : escapeHtml(formatCurrency(settingsPreview.bonus_minimum))}</strong></div>
        <div><span>Bônus por compra</span><strong>${settingsPreview.bonus_amount == null ? "—" : escapeHtml(formatCurrency(settingsPreview.bonus_amount))}</strong></div>
        <div><span>Histórico de origem</span><strong>${result.source?.exported_at ? escapeHtml(formatDateTime(result.source.exported_at)) : "Data não informada"}</strong></div>
      </div>
      ${warnings.length ? `<div class="prospection-import-alert"><i class="fa-solid fa-wand-magic-sparkles"></i><div>${warnings.map((warning) => `<span>${escapeHtml(warning)}</span>`).join("")}</div></div>` : ""}
      ${Number(prospectCounts.skipped_expired || 0) ? `<div class="prospection-import-alert"><i class="fa-solid fa-clock-rotate-left"></i><span>${escapeHtml(prospectCounts.skipped_expired)} registro(s) anteriores a dois anos serão ignorados conforme a política de retenção.</span></div>` : ""}
      ${Number(normalized.missing_names || 0) ? `<small class="prospection-import-footnote">Contatos sem nome recebem uma identificação rastreável; nenhum histórico válido é perdido.</small>` : ""}
      <label class="prospection-import-consent"><input type="checkbox" data-prospection-import-consent /><span>Confirmo a importação para <strong>${escapeHtml(storeById(draft.storeId)?.name || "esta loja")}</strong>. Os dados serão mesclados sem apagar os registros atuais.</span></label>
      <p class="prospection-form-message" data-dialog-message></p>`;
  }

  function openImportDialog(storeId, nextDraft = null) {
    if (!canImportProspectionBackup()) {
      bridge.notify("Apenas o Admin ou a Agência podem importar dados.", "error");
      return;
    }
    const store = storeById(storeId);
    if (!store || !isLicensedStore(storeId)) {
      bridge.notify("Cliente não encontrado ou sem acesso a Prospecções.", "error");
      return;
    }
    const draft = { storeId, ...(nextDraft || {}) };
    const isBusy = ["validating", "importing"].includes(draft.status);
    const body = `<div class="prospection-import-shell">
      ${importTargetMarkup(store)}
      <div class="prospection-import-layout">
        <section class="prospection-import-main">
          ${importFileCardMarkup(draft)}
          ${importPreviewMarkup(draft)}
        </section>
        <aside class="prospection-import-guardrails"><p class="eyebrow">O que será importado</p><ul><li><i class="fa-solid fa-check"></i>Prospecções e seus históricos</li><li><i class="fa-solid fa-check"></i>Profissionais e etiquetas</li><li><i class="fa-solid fa-check"></i>Retornos, compras, valores e OS</li><li><i class="fa-solid fa-check"></i>Meta e regras de bonificação</li></ul><p class="eyebrow">O que fica preservado</p><ul class="is-muted"><li><i class="fa-solid fa-lock"></i>Nome e login da loja</li><li><i class="fa-solid fa-lock"></i>Logo, cores e permissões</li><li><i class="fa-solid fa-lock"></i>Dados que já existem</li></ul></aside>
      </div>
      <div class="prospection-import-actions"><button class="prospection-button is-secondary" type="button" data-prospection-action="return-configuration" data-store-id="${escapeHtml(storeId)}"${isBusy ? " disabled" : ""}><i class="fa-solid fa-arrow-left"></i>Voltar às configurações</button>${draft.validation ? `<button class="prospection-button" type="button" data-prospection-action="confirm-import" data-store-id="${escapeHtml(storeId)}" disabled><i class="fa-solid ${draft.status === "importing" ? "fa-circle-notch fa-spin" : "fa-file-import"}"></i>${draft.status === "importing" ? "Importando…" : draft.validation?.already_imported ? "Conferir sem duplicar" : `Importar para ${escapeHtml(store.name)}`}</button>` : ""}</div>
    </div>`;
    openDialog(dialogShell({ eyebrow: "Migração de dados", title: "Importar backup do Prospec", body, wide: true }));
    importDraft = draft;
  }

  async function handleImportFile(input, droppedFile = null) {
    const storeId = input.dataset.storeId || "";
    const file = droppedFile || input.files?.[0];
    if (!file || !canImportProspectionBackup()) return;
    const nonce = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let draft = { storeId, fileName: file.name, fileSize: file.size, nonce, status: "validating" };
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("O arquivo excede o limite de 10 MB.");
      if (!file.name.toLowerCase().endsWith(".json")) throw new Error("Selecione um arquivo com extensão .json.");
      const payload = JSON.parse(await file.text());
      const localSummary = summarizeBackupPayload(payload);
      draft = { ...draft, payload, localSummary };
      openImportDialog(storeId, draft);
      const validation = normalizeRpcObject(await bridge.rpc("lc_import_prospec_backup", {
        p_store_id: storeId,
        p_payload: payload,
        p_validate_only: true,
      }));
      if (importDraft?.nonce !== nonce) return;
      openImportDialog(storeId, { ...draft, status: "ready", validation });
    } catch (error) {
      const message = readableError(error);
      if (draft.payload && (!importDraft || importDraft.nonce !== nonce)) return;
      openImportDialog(storeId, { ...draft, status: "error", error: message });
      bridge.notify(message, "error");
    }
  }

  function importResultMarkup(store, result) {
    const counts = result.counts || {};
    const prospectCounts = counts.prospects || {};
    const professionalCounts = counts.professionals || {};
    const tagCounts = counts.tags || {};
    const repeated = result.already_imported === true;
    return `<div class="prospection-import-result">
      <span class="prospection-import-result-icon"><i class="fa-solid ${repeated ? "fa-shield" : "fa-circle-check"}"></i></span>
      <div><p class="eyebrow">${repeated ? "Backup protegido" : "Importação concluída"}</p><h3>${repeated ? "Nenhum dado foi duplicado" : `Dados adicionados a ${escapeHtml(store.name)}`}</h3><span>${repeated ? "Este mesmo arquivo já havia sido processado nesta loja." : "O lote foi gravado de forma atômica e já está disponível nas análises."}</span></div>
      <div class="prospection-import-metrics">
        ${importMetricMarkup("fa-plus", prospectCounts.inserted || 0, "Prospecções novas")}
        ${importMetricMarkup("fa-rotate", prospectCounts.updated || 0, "Atualizadas")}
        ${importMetricMarkup("fa-user-plus", professionalCounts.created || 0, "Profissionais novos")}
        ${importMetricMarkup("fa-tag", tagCounts.created || 0, "Etiquetas novas")}
        ${importMetricMarkup("fa-shield-halved", prospectCounts.unchanged || 0, "Já sincronizadas")}
      </div>
      <button class="prospection-button" type="button" data-prospection-action="return-configuration" data-store-id="${escapeHtml(store.id)}"><i class="fa-solid fa-check"></i>Concluir e revisar</button>
    </div>`;
  }

  async function executeBackupImport() {
    const draft = importDraft;
    if (!draft?.payload || !draft?.validation || draft.status === "importing") return;
    const consent = root.querySelector("[data-prospection-import-consent]");
    if (!consent?.checked) {
      const message = root.querySelector("[data-dialog-message]");
      if (message) message.textContent = "Confirme a loja de destino antes de importar.";
      return;
    }
    const nonce = draft.nonce;
    openImportDialog(draft.storeId, { ...draft, status: "importing" });
    try {
      const result = normalizeRpcObject(await bridge.rpc("lc_import_prospec_backup", {
        p_store_id: draft.storeId,
        p_payload: draft.payload,
        p_validate_only: false,
      }));
      await reload({ configuration: true });
      const store = storeById(draft.storeId);
      if (importDraft?.nonce !== nonce || !store) return;
      openDialog(dialogShell({
        eyebrow: "Importação segura",
        title: result.already_imported ? "Backup já conferido" : "Tudo pronto",
        body: importResultMarkup(store, result),
      }));
      bridge.notify(result.already_imported ? "Este backup já estava importado; nada foi duplicado." : "Backup importado com sucesso.");
    } catch (error) {
      const message = readableError(error);
      if (importDraft?.nonce === nonce) openImportDialog(draft.storeId, { ...draft, status: "ready", error: message });
      bridge.notify(message, "error");
    }
  }

  function configurationRowMarkup(store) {
    const draft = configurationDraftFor(store.id) || createConfigurationDraft(store.id);
    const config = draft.settings;
    const canManagePaymentSchedule = canConfigureBonusPayment(store);
    const paymentSchedulePending = !weeklyBonusSummaryAvailable || !canManagePaymentSchedule;
    const paymentScheduleHelper = !canManagePaymentSchedule
      ? "Somente o Admin ou a agência responsável pode alterar este dia."
      : !weeklyBonusSummaryAvailable
        ? "Disponível após a atualização segura do banco."
        : "Pagamento na semana seguinte ao fechamento de domingo.";
    return `<article class="admin-store-settings-panel prospection-config-row" data-config-store="${escapeHtml(store.id)}" style="--account-color:${escapeHtml(config.accentColor)}">
      <div class="prospection-config-row-header"><div class="prospection-account-identity">${accountVisual(store.avatarUrl || "", store.name, "fa-store", config.logoBackgroundColor)}<div><strong>${escapeHtml(store.name)}</strong><span>Metas, identidade, categorias, subcategorias e equipe</span></div></div>${["admin", "technician"].includes(bridge.profile.role) ? `<button class="secondary-button prospection-import-trigger" type="button" data-prospection-action="open-import" data-store-id="${escapeHtml(store.id)}"><i class="fa-solid fa-file-import"></i><span>Importar dados</span></button>` : ""}</div>
      <div class="prospection-config-section-heading"><div><span>Metas e identidade</span><small>Regras comerciais e aparência desta loja.</small></div></div>
      <div class="store-settings-fields prospection-config-grid" data-prospection-settings-editor data-store-id="${escapeHtml(store.id)}">
        <label class="prospection-field">Meta diária<input name="dailyGoal" data-config-setting="dailyGoal" type="number" min="1" max="9999" value="${config.dailyGoal}" /></label>
        <label class="prospection-field">Compra mínima para bônus<input name="bonusMinimum" data-config-setting="bonusMinimum" type="number" min="0" step="0.01" value="${config.bonusMinimum}" /></label>
        <label class="prospection-field">Bônus por compra válida<input name="bonusAmount" data-config-setting="bonusAmount" type="number" min="0" step="0.01" value="${config.bonusAmount}" /></label>
        <label class="prospection-field prospection-payment-schedule-field"><span>Dia do pagamento</span><select name="bonusPaymentWeekday" data-config-setting="bonusPaymentWeekday"${paymentSchedulePending ? " disabled" : ""}>${bonusPaymentWeekdayOptions(config.bonusPaymentWeekday)}</select><small>${escapeHtml(paymentScheduleHelper)}</small></label>
        <label class="prospection-field prospection-color-field"><span>Cor de destaque</span><span class="prospection-color-control"><input name="accentColor" data-config-setting="accentColor" type="color" value="${escapeHtml(config.accentColor)}" /><code>${escapeHtml(config.accentColor.toUpperCase())}</code></span></label>
        <label class="prospection-field prospection-color-field"><span>Fundo da logo</span><span class="prospection-color-control"><input name="logoBackgroundColor" data-config-setting="logoBackgroundColor" type="color" value="${escapeHtml(config.logoBackgroundColor)}" /><code>${escapeHtml(config.logoBackgroundColor.toUpperCase())}</code></span></label>
      </div>
      <div class="store-managers-grid prospection-config-columns">
        ${categoryManagerMarkup(store.id, draft)}
        ${professionalManagerMarkup(store.id, draft)}
      </div>
      <footer class="prospection-config-savebar"><div class="prospection-config-save-status${draft.dirty ? " is-dirty" : ""}" data-config-save-status aria-live="polite">${draft.dirty ? '<i class="fa-solid fa-circle-exclamation"></i><span><strong>Alterações não salvas</strong><small>Revise e salve tudo de uma vez.</small></span>' : '<i class="fa-solid fa-circle-check"></i><span><strong>Tudo salvo</strong><small>A configuração está sincronizada.</small></span>'}</div><button class="primary-button config-save-button" type="button" data-prospection-action="save-configuration" data-store-id="${escapeHtml(store.id)}"${draft.dirty ? "" : " disabled"}><i class="fa-solid fa-check"></i>Salvar alterações</button></footer>
    </article>`;
  }

  function categoryManagerMarkup(storeId, draft = configurationDraftFor(storeId)) {
    const storeCategories = draft?.categories || [];
    return `<section class="store-mini-manager prospection-category-manager">
      <form class="store-manager-form prospection-inline-form" data-prospection-category-form data-store-id="${escapeHtml(storeId)}"><input name="name" maxlength="60" placeholder="Nova categoria" value="${escapeHtml(draft?.pendingCategoryName || "")}" required /><button class="secondary-button" type="submit"><i class="fa-solid fa-plus"></i>Categoria</button></form>
      <div class="prospection-category-list">
        ${storeCategories.map((category, categoryIndex) => categoryEditorMarkup(category, categoryIndex, storeCategories.length, storeId)).join("") || `<div class="prospection-empty is-compact"><strong>Nenhuma categoria</strong><span>Crie a primeira categoria para organizar as subcategorias.</span></div>`}
      </div>
    </section>`;
  }

  function professionalManagerMarkup(storeId, draft = configurationDraftFor(storeId)) {
    const professionalsMarkup = draft.professionals.map((professional) => `<div class="store-professional-row prospection-managed-item" data-prospection-professional-update data-professional-id="${escapeHtml(professional.id)}"><input name="name" data-config-professional-name value="${escapeHtml(professional.name)}" maxlength="100" aria-label="Nome do profissional ${escapeHtml(professional.name)}" /><label class="store-professional-active"><input name="active" data-config-professional-active type="checkbox"${professional.active ? " checked" : ""} aria-label="Profissional ${escapeHtml(professional.name)} ativo em Prospecções" /><span class="prospection-toggle-track" aria-hidden="true"></span><em data-professional-status>${professional.active ? "Ativo" : "Inativo"}</em></label><button class="prospection-icon-action is-danger prospection-professional-delete" type="button" data-prospection-action="delete-professional" data-store-id="${escapeHtml(storeId)}" data-professional-id="${escapeHtml(professional.id)}" aria-label="Remover ${escapeHtml(professional.name)} da equipe"><i class="fa-solid fa-user-minus" aria-hidden="true"></i></button></div>`).join("");
    const removalsMarkup = draft.removedProfessionals.map(({ professional, persisted }) => `<div class="prospection-professional-removal"><span><i class="fa-solid fa-user-slash"></i><strong>${escapeHtml(professional.name)}</strong> ${persisted ? "sairá da equipe ao salvar" : "foi removido do rascunho"}</span><button type="button" data-prospection-action="undo-delete-professional" data-store-id="${escapeHtml(storeId)}" data-professional-id="${escapeHtml(professional.id)}"><i class="fa-solid fa-rotate-left"></i>Desfazer</button></div>`).join("");
    return `<section class="store-mini-manager prospection-professional-manager"><div class="prospection-manager-heading"><div><span>Profissionais</span><small>Ative para Prospecções. Pessoas inativas continuam disponíveis em Atendimentos.</small></div></div><form class="store-manager-form prospection-inline-form" data-prospection-professional-form data-store-id="${escapeHtml(storeId)}"><input name="name" maxlength="100" placeholder="Nome do profissional" value="${escapeHtml(draft.pendingProfessionalName)}" required /><button class="secondary-button" type="submit"><i class="fa-solid fa-plus"></i>Criar</button></form><div class="prospection-managed-items prospection-professional-list">${professionalsMarkup || `<div class="prospection-empty is-compact"><strong>Nenhum profissional</strong><span>Cadastre quem será responsável pelos atendimentos.</span></div>`}</div>${removalsMarkup ? `<div class="prospection-professional-removal-list" aria-label="Profissionais aguardando remoção da equipe">${removalsMarkup}</div>` : ""}</section>`;
  }

  function categoryEditorMarkup(category, categoryIndex, categoryCount, storeId) {
    const categoryTags = category.tags || [];
    return `<article class="prospection-category-card">
      <div class="prospection-category-header">
        <div class="prospection-category-name" data-prospection-category-update data-category-id="${escapeHtml(category.id)}"><span class="prospection-drag-handle"><i class="fa-solid fa-grip-vertical"></i></span><input name="name" data-config-category-name value="${escapeHtml(category.name)}" maxlength="60" aria-label="Nome da categoria" /></div>
        <div class="prospection-order-actions"><button class="prospection-icon-action" type="button" data-prospection-action="move-category" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(category.id)}" data-direction="up"${categoryIndex === 0 ? " disabled" : ""} aria-label="Mover categoria para cima"><i class="fa-solid fa-chevron-up"></i></button><button class="prospection-icon-action" type="button" data-prospection-action="move-category" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(category.id)}" data-direction="down"${categoryIndex === categoryCount - 1 ? " disabled" : ""} aria-label="Mover categoria para baixo"><i class="fa-solid fa-chevron-down"></i></button><button class="prospection-icon-action is-danger" type="button" data-prospection-action="delete-category" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(category.id)}" aria-label="Excluir categoria"><i class="fa-solid fa-trash"></i></button></div>
      </div>
      <form class="store-manager-form prospection-inline-form is-tag-form" data-prospection-tag-form data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(category.id)}"><input name="label" maxlength="60" placeholder="Nova subcategoria em ${escapeHtml(category.name)}" value="${escapeHtml(category.pendingTagName || "")}" required /><button class="secondary-button" type="submit"><i class="fa-solid fa-plus"></i>Subcategoria</button></form>
      <div class="prospection-tag-editor-list">
        ${categoryTags.map((tag, tagIndex) => tagEditorMarkup(tag, tagIndex, categoryTags.length, storeId, category.id)).join("") || `<small>Nenhuma subcategoria nesta categoria.</small>`}
      </div>
    </article>`;
  }

  function tagEditorMarkup(tag, tagIndex, tagCount, storeId, categoryId) {
    return `<div class="prospection-tag-editor-row" data-prospection-tag-update data-store-id="${escapeHtml(storeId)}" data-tag-id="${escapeHtml(tag.id)}" data-category-id="${escapeHtml(categoryId)}"><span class="prospection-drag-handle"><i class="fa-solid fa-tag"></i></span><input name="label" data-config-tag-label value="${escapeHtml(tag.label)}" maxlength="60" aria-label="Nome da etiqueta" /><div class="prospection-order-actions"><button class="prospection-icon-action" type="button" data-prospection-action="move-tag" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(categoryId)}" data-tag-id="${escapeHtml(tag.id)}" data-direction="up"${tagIndex === 0 ? " disabled" : ""} aria-label="Mover etiqueta para cima"><i class="fa-solid fa-chevron-up"></i></button><button class="prospection-icon-action" type="button" data-prospection-action="move-tag" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(categoryId)}" data-tag-id="${escapeHtml(tag.id)}" data-direction="down"${tagIndex === tagCount - 1 ? " disabled" : ""} aria-label="Mover etiqueta para baixo"><i class="fa-solid fa-chevron-down"></i></button><button class="prospection-icon-action is-danger" type="button" data-prospection-action="delete-tag" data-store-id="${escapeHtml(storeId)}" data-category-id="${escapeHtml(categoryId)}" data-tag-id="${escapeHtml(tag.id)}" aria-label="Excluir etiqueta"><i class="fa-solid fa-trash"></i></button></div></div>`;
  }

  function reportRows(storeIds) {
    return storeIds.map((storeId) => {
      const store = storeById(storeId) || { name: "Cliente" };
      const rows = prospectsFor(storeId);
      return { storeId, name: store.name, ...metricsFor(rows) };
    }).sort((a, b) => b.purchased - a.purchased || b.total - a.total);
  }

  function openReports(requestedStoreId = "") {
    const storeIds = requestedStoreId ? [requestedStoreId] : licensedScopedStores().map((store) => store.id);
    const rows = reportRows(storeIds);
    const table = rows.length ? `<div style="overflow:auto"><table class="prospection-report-table"><thead><tr><th>Cliente</th><th>Prospecções</th><th>Vieram</th><th>Compraram</th><th>Conversão</th><th>Bônus</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${row.total}</td><td>${row.returned}</td><td>${row.purchased}</td><td>${row.conversion}%</td><td>${formatCurrency(row.bonus)}</td></tr>`).join("")}</tbody></table></div>` : emptyMarkup("Sem dados para relatório", "Registre prospecções para gerar o consolidado.");
    openDialog(dialogShell({
      eyebrow: "Relatórios",
      title: `Consolidado · ${periodWindow().label}`,
      wide: true,
      body: `<div class="prospection-account-actions"><button class="prospection-button" type="button" data-prospection-action="export-report" data-store-id="${escapeHtml(requestedStoreId)}"><i class="fa-solid fa-file-csv"></i>Exportar CSV</button></div>${table}`,
    }));
  }

  function exportReport(requestedStoreId = "") {
    const storeIds = requestedStoreId ? [requestedStoreId] : licensedScopedStores().map((store) => store.id);
    const rows = reportRows(storeIds);
    const csvRows = [["Cliente", "Prospeccoes", "Vieram", "Compraram", "Conversao", "Bonificacao"], ...rows.map((row) => [row.name, row.total, row.returned, row.purchased, `${row.conversion}%`, row.bonus.toFixed(2)])];
    const csv = csvRows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(";")).join("\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `prospeccoes-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    bridge.notify("Relatório exportado");
  }

  function exportArchivedProspections() {
    if (!archiveProspects.length) {
      bridge.notify("Nenhum registro disponível para exportação.", "error");
      return;
    }
    const probabilityLabels = Object.fromEntries(Object.entries(PROBABILITIES).map(([key, value]) => [key, value.label]));
    const csvRows = [[
      "Cliente", "Nome", "Telefone", "CPF", "Anotacoes", "Probabilidade", "Categorias e etiquetas",
      "Profissional", "Criado em", "Retornou em", "Comprou em", "Valor da compra", "OS", "Atualizado em",
    ], ...archiveProspects.map((row) => [
      row.storeName, row.name, row.phone, row.cpf, row.notes, probabilityLabels[row.probability] || row.probability,
      row.tagValues.join(" | "), row.professionalName, formatDateTime(row.createdAt), formatDateTime(row.returnedAt),
      formatDateTime(row.purchasedAt), row.purchaseAmount ? row.purchaseAmount.toFixed(2).replace(".", ",") : "",
      row.purchaseOrder, formatDateTime(row.updatedAt),
    ])];
    const csv = csvRows.map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `historico-prospeccoes-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    bridge.notify(`${archiveProspects.length} registros exportados.`);
  }

  async function mutate(task, successMessage, { configuration = false, closeDialog = false } = {}) {
    if (loading) return false;
    loading = true;
    try {
      await task();
      await reload({ configuration });
      if (closeDialog) closeDialogs();
      loading = false;
      render();
      if (successMessage) bridge.notify(successMessage);
      return true;
    } catch (error) {
      const message = readableError(error);
      const target = root.querySelector("[data-dialog-message]") || root.querySelector("#prospectionFormMessage");
      if (target) target.textContent = message;
      bridge.notify(message, "error");
      return false;
    } finally {
      loading = false;
    }
  }

  function showProspectProfessionalError(form, message) {
    const picker = form.querySelector("[data-prospection-professional-picker]");
    const feedback = form.querySelector("#prospectionProfessionalMessage") || form.querySelector("#prospectionFormMessage");
    if (feedback) feedback.textContent = message;
    picker?.setAttribute("aria-invalid", "true");
    const control = form.querySelector('input[name="professionalId"]:not(:disabled)') || picker;
    control?.focus();
  }

  function clearProspectProfessionalError(form) {
    form.querySelector("[data-prospection-professional-picker]")?.removeAttribute("aria-invalid");
    const feedback = form.querySelector("#prospectionProfessionalMessage");
    if (feedback) feedback.textContent = "";
  }

  function prospectProfessionalChoice(storeId, professionalId, editing = null) {
    if (!professionalId) return null;
    const professional = professionals.find((row) => row.id === professionalId);
    if (professional?.storeId === storeId && professional.active) return professional;
    // Arquivados podem sair da configuração, mas o registro autorizado mantém
    // seu vínculo histórico. Apenas esse mesmo ID pode ser preservado na edição;
    // o RPC também valida o vínculo original no banco.
    if (editing?.storeId === storeId && editing.professionalId === professionalId
      && (!professional || professional.storeId === storeId)) {
      return { id: professionalId, storeId, name: professional?.name || editing.professionalName || "Responsável histórico", active: false };
    }
    return null;
  }

  async function saveProspect(form) {
    const data = new FormData(form);
    const name = String(data.get("name") || "").trim();
    if (!name) return;
    const storeId = bridge.profile.role === "store" ? bridge.profile.storeId : selectedStoreId;
    const prospectId = String(data.get("prospectId") || "").trim();
    const editing = editingId ? prospects.find((row) => row.id === editingId && row.storeId === storeId) : null;
    if ((editingId || prospectId) && (!editing || prospectId !== editing.id)) {
      showProspectProfessionalError(form, "Esta prospecção não está disponível nesta loja. Atualize a página e tente novamente.");
      return false;
    }
    const professionalId = String(data.get("professionalId") || "").trim();
    const professional = prospectProfessionalChoice(storeId, professionalId, editing);
    if (!professional) {
      const message = !professionalId
        ? "Selecione o profissional responsável pela prospecção."
        : "Selecione um profissional ativo desta loja. O responsável arquivado só pode ser mantido no registro original.";
      showProspectProfessionalError(form, message);
      return false;
    }
    clearProspectProfessionalError(form);
    const selectedTags = data.getAll("tags").map(String);
    const wasEditing = Boolean(editingId);
    const saved = await mutate(() => bridge.rpc("lc_upsert_prospection", {
      p_prospection_id: prospectId || null,
      p_store_id: storeId,
      p_name: name,
      p_phone: String(data.get("phone") || "").trim() || null,
      p_cpf: String(data.get("cpf") || "").trim() || null,
      p_notes: String(data.get("notes") || "").trim() || null,
      p_probability: String(data.get("probability") || "blue"),
      p_tags: selectedTags,
      p_professional_id: professional.id,
    }), wasEditing ? "Prospecção atualizada" : "Prospecção registrada");
    if (saved) {
      editingId = "";
      prospectPrefill = null;
      render();
    }
    return saved;
  }

  async function setOutcome(prospectId, values, message) {
    await mutate(() => bridge.rpc("lc_set_prospection_outcome", {
      p_prospection_id: prospectId,
      p_returned: values.returned ?? null,
      p_purchased: values.purchased ?? null,
      p_purchase_amount: values.purchaseAmount ?? null,
      p_purchase_order: values.purchaseOrder ?? null,
    }), message, { closeDialog: values.closeDialog });
  }

  async function savePurchase(form) {
    const data = new FormData(form);
    const amount = parseMoney(data.get("purchaseAmount"));
    const order = String(data.get("purchaseOrder") || "").trim();
    if (amount <= 0 || !order) {
      root.querySelector("[data-dialog-message]").textContent = "Informe um valor maior que zero e o número da OS.";
      return;
    }
    await setOutcome(pendingPurchaseId, { returned: true, purchased: true, purchaseAmount: amount, purchaseOrder: order, closeDialog: true }, "Compra registrada");
  }

  async function deleteProspect(prospectId) {
    await mutate(() => bridge.rpc("lc_delete_prospection", { p_prospection_id: prospectId }), "Prospecção excluída", { closeDialog: true });
    if (editingId === prospectId) editingId = "";
  }

  function validateConfigurationDraft(draft) {
    const payload = buildConfigurationPayload(draft);
    const { settings: nextSettings } = payload;
    if (!Number.isInteger(nextSettings.daily_goal) || nextSettings.daily_goal < 1 || nextSettings.daily_goal > 9999) return "Informe uma meta diária entre 1 e 9.999.";
    if (!Number.isFinite(nextSettings.bonus_minimum) || nextSettings.bonus_minimum < 0) return "A compra mínima não pode ser negativa.";
    if (!Number.isFinite(nextSettings.bonus_amount) || nextSettings.bonus_amount < 0) return "O bônus por compra não pode ser negativo.";
    if (!Number.isInteger(nextSettings.bonus_payment_weekday) || nextSettings.bonus_payment_weekday < 1 || nextSettings.bonus_payment_weekday > 7) return "Escolha um dia válido para o pagamento semanal.";
    if (!/^#[0-9a-f]{6}$/i.test(nextSettings.accent_color) || !/^#[0-9a-f]{6}$/i.test(nextSettings.logo_background_color)) return "Escolha cores válidas para a loja e para o fundo da logo.";

    const categoryNames = new Set();
    const tagNames = new Set();
    for (const category of payload.categories) {
      if (!category.name || category.name.length > 60) return "Toda categoria precisa de um nome com até 60 caracteres.";
      const categoryKey = normalize(category.name);
      if (categoryNames.has(categoryKey)) return `A categoria “${category.name}” está repetida.`;
      categoryNames.add(categoryKey);
      for (const tag of category.tags) {
        if (!tag.label || tag.label.length > 60) return "Toda subcategoria precisa de um nome com até 60 caracteres.";
        const tagKey = normalize(tag.label);
        if (tagNames.has(tagKey)) return `A subcategoria “${tag.label}” está repetida.`;
        tagNames.add(tagKey);
      }
    }

    const professionalNames = new Set();
    for (const professional of payload.professionals) {
      if (!professional.name || professional.name.length > 100) return "Todo profissional precisa de um nome com até 100 caracteres.";
      const professionalKey = normalize(professional.name);
      if (professionalNames.has(professionalKey)) return `O profissional “${professional.name}” está repetido.`;
      professionalNames.add(professionalKey);
    }
    return "";
  }

  async function saveConfigurationDraft(storeId, { renderAfter = true, notify = true } = {}) {
    const draft = configurationDraftFor(storeId);
    if (!draft || !draft.dirty) return true;
    const validationMessage = validateConfigurationDraft(draft);
    if (validationMessage) {
      bridge.notify(validationMessage, "error");
      return false;
    }
    if (configurationSession?.saving) return false;
    const payload = buildConfigurationPayload(draft);
    configurationSession.scrollTop = root.querySelector("[data-prospection-configuration-dialog] .admin-settings-panel")?.scrollTop || configurationSession.scrollTop || 0;
    setConfigurationSavingState(true);
    let committed = false;
    try {
      const result = normalizeRpcObject(await bridge.rpc("lc_save_prospection_configuration", {
        p_store_id: storeId,
        p_payload: payload,
      }));
      committed = true;
      if (result.revision) draft.baseRevision = result.revision;
      draft.baseline = JSON.stringify(buildConfigurationPayload(draft));
      draft.dirty = false;

      let reloadError = null;
      for (const delay of [0, 250, 750]) {
        if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
        try {
          await reload({ configuration: true });
          reloadError = null;
          break;
        } catch (error) {
          reloadError = error;
        }
      }
      if (reloadError) {
        configurationNeedsRefresh = true;
        if (configurationSession) configurationSession.recoveryRequired = true;
        bridge.notify("As alterações foram salvas, mas a tela não conseguiu atualizar. Feche e reabra a configuração para sincronizar.", "warning");
        return true;
      }
      if (!configurationSession) return true;
      configurationSession.drafts.set(storeId, createConfigurationDraft(storeId));
      if (renderAfter) render();
      if (notify) bridge.notify("Todas as alterações foram salvas.");
      return true;
    } catch (error) {
      const message = readableError(error);
      bridge.notify(committed ? `As alterações foram salvas, mas houve uma falha ao atualizar a tela: ${message}` : message, committed ? "warning" : "error");
      return false;
    } finally {
      if (configurationSession) {
        setConfigurationSavingState(false);
        if (renderAfter && !configurationSession.recoveryRequired) renderConfigurationDialog({ preserveSession: true });
        else configurationSession.drafts.forEach((item) => syncConfigurationDirty(item));
      }
    }
  }

  async function saveAllDirtyConfigurations({ renderAfter = true } = {}) {
    if (!configurationSession) return true;
    const storeIds = [...configurationSession.drafts.values()].filter((draft) => draft.dirty).map((draft) => draft.storeId);
    for (const storeId of storeIds) {
      const saved = await saveConfigurationDraft(storeId, { renderAfter: false, notify: storeIds.length === 1 });
      if (!saved) {
        if (renderAfter && configurationSession) renderConfigurationDialog({ preserveSession: true });
        return false;
      }
    }
    if (storeIds.length > 1) bridge.notify(`Configurações de ${storeIds.length} clientes salvas.`);
    if (renderAfter && configurationSession && !configurationSession.recoveryRequired) {
      render();
      renderConfigurationDialog({ preserveSession: true });
    }
    return true;
  }

  function applyAnalysisFilters(form) {
    const data = new FormData(form);
    const nextStart = String(data.get("startDate") || "");
    const nextEnd = String(data.get("endDate") || "");
    if (!validateAnalysisDateRange(nextStart, nextEnd, bridge)) return;
    const nextStoreId = bridge.profile.role === "store" ? bridge.profile.storeId : String(data.get("storeId") || "");
    if (nextStoreId !== analysisStoreId) analysisProfessionalId = "all";
    else analysisProfessionalId = String(data.get("professionalId") || "all");
    analysisQueryFilters = readAnalysisQueryFilters(data);
    analysisStartDate = nextStart;
    analysisEndDate = nextEnd;
    analysisPeriod = "custom";
    calendarDate = new Date(`${nextStart}T12:00:00`);
    openAnalysis(nextStoreId, { preserveFilters: true });
  }

  function applyBonusFilters(form) {
    const data = new FormData(form);
    const nextStart = String(data.get("startDate") || "");
    const nextEnd = String(data.get("endDate") || "");
    if (nextStart && nextEnd && nextStart > nextEnd) {
      bridge.notify("A data inicial não pode ser posterior à data final.", "error");
      return;
    }
    const nextStoreId = bridge.profile.role === "store" ? bridge.profile.storeId : String(data.get("storeId") || "");
    if (nextStoreId !== bonusStoreId) bonusProfessionalId = "all";
    else bonusProfessionalId = String(data.get("professionalId") || "all");
    bonusStartDate = nextStart;
    bonusEndDate = nextEnd;
    openBonus(nextStoreId);
  }

  function applyDateShortcut(target, shortcut) {
    const range = shortcutRange(shortcut);
    if (target === "attendance") {
      const state = ensureAttendanceListState();
      state.startDate = formatDateInput(range.start);
      state.endDate = formatDateInput(range.end);
      state.loaded = false;
      state.error = "";
      if (state.loading) {
        attendanceListRequest += 1;
        state.loading = false;
      }
      loadAttendanceOpportunities();
      return;
    }
    if (target === "bonus") {
      bonusStartDate = formatDateInput(range.start);
      bonusEndDate = formatDateInput(range.end);
      openBonus(bonusStoreId || selectedStoreId);
      return;
    }
    analysisStartDate = formatDateInput(range.start);
    analysisEndDate = formatDateInput(range.end);
    analysisPeriod = "custom";
    calendarDate = range.start;
    openAnalysis(analysisStoreId || selectedStoreId, { preserveFilters: true });
  }

  function setAnalysisPeriod(period) {
    if (!["daily", "weekly", "monthly", "yearly"].includes(period)) return;
    analysisPeriod = period;
    const range = analysisPresetRange(period, analysisEndDate || analysisDateKey());
    analysisStartDate = range.startDate;
    analysisEndDate = range.endDate;
    calendarDate = analysisLocalDate(range.startDate);
    openAnalysis(analysisStoreId || selectedStoreId, { preserveFilters: true });
  }

  function addTag(form) {
    const draft = configurationDraftFor(form.dataset.storeId);
    const category = draft?.categories.find((item) => item.id === form.dataset.categoryId);
    const label = String(category?.pendingTagName || new FormData(form).get("label") || "").trim();
    if (!draft || !category || !label) return;
    const clientKey = category.pendingTagClientKey || createConfigurationClientKey("tag");
    category.tags.push({ id: clientKey, clientKey, storeId: draft.storeId, categoryId: category.id, label, sortOrder: category.tags.length * 10 + 10 });
    category.pendingTagName = "";
    category.pendingTagClientKey = createConfigurationClientKey("tag");
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
  }

  function saveCategory(form) {
    const draft = configurationDraftFor(form.dataset.storeId);
    const name = String(draft?.pendingCategoryName || new FormData(form).get("name") || "").trim();
    if (!draft || !name) return;
    const clientKey = draft.pendingCategoryClientKey || createConfigurationClientKey("category");
    draft.categories.push({ id: clientKey, clientKey, storeId: draft.storeId, name, sortOrder: draft.categories.length * 10 + 10, tags: [], pendingTagName: "", pendingTagClientKey: createConfigurationClientKey("tag") });
    draft.pendingCategoryName = "";
    draft.pendingCategoryClientKey = createConfigurationClientKey("category");
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
  }

  function moveCategory(storeId, categoryId, direction) {
    const draft = configurationDraftFor(storeId);
    if (!draft) return;
    const index = draft.categories.findIndex((row) => row.id === categoryId);
    const nextIndex = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= draft.categories.length) return;
    [draft.categories[index], draft.categories[nextIndex]] = [draft.categories[nextIndex], draft.categories[index]];
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
  }

  function moveTag(storeId, categoryId, tagId, direction) {
    const draft = configurationDraftFor(storeId);
    const category = draft?.categories.find((row) => row.id === categoryId);
    if (!draft || !category) return;
    const index = category.tags.findIndex((row) => row.id === tagId);
    const nextIndex = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= category.tags.length) return;
    [category.tags[index], category.tags[nextIndex]] = [category.tags[nextIndex], category.tags[index]];
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
  }

  function deleteCategory(storeId, categoryId) {
    const draft = configurationDraftFor(storeId);
    const category = draft?.categories.find((row) => row.id === categoryId);
    if (!draft || !category) return;
    if (isPersistedConfigurationId(category.id)) draft.deletedCategoryIds.push(category.id);
    category.tags.forEach((tag) => {
      if (isPersistedConfigurationId(tag.id)) draft.deletedTagIds.push(tag.id);
    });
    draft.categories = draft.categories.filter((row) => row.id !== category.id);
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
    bridge.notify("A categoria será excluída quando você salvar as alterações.");
  }

  function deleteTag(storeId, categoryId, tagId) {
    const draft = configurationDraftFor(storeId);
    const category = draft?.categories.find((row) => row.id === categoryId);
    const tag = category?.tags.find((row) => row.id === tagId);
    if (!draft || !category || !tag) return;
    if (isPersistedConfigurationId(tag.id)) draft.deletedTagIds.push(tag.id);
    category.tags = category.tags.filter((row) => row.id !== tag.id);
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
    bridge.notify("A subcategoria será excluída quando você salvar as alterações.");
  }

  function addProfessional(form) {
    const draft = configurationDraftFor(form.dataset.storeId);
    const name = String(draft?.pendingProfessionalName || new FormData(form).get("name") || "").trim();
    if (!draft || !name) return;
    const clientKey = draft.pendingProfessionalClientKey || createConfigurationClientKey("professional");
    draft.professionals.push({ id: clientKey, clientKey, storeId: draft.storeId, name, active: true });
    draft.pendingProfessionalName = "";
    draft.pendingProfessionalClientKey = createConfigurationClientKey("professional");
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
  }

  function deleteProfessional(storeId, professionalId) {
    const draft = configurationDraftFor(storeId);
    const index = draft?.professionals.findIndex((professional) => professional.id === professionalId) ?? -1;
    if (!draft || index < 0) return;
    const [professional] = draft.professionals.splice(index, 1);
    const persisted = isPersistedConfigurationId(professional.id);
    if (persisted) {
      if (!draft.deletedProfessionalIds.includes(professional.id)) draft.deletedProfessionalIds.push(professional.id);
    }
    draft.removedProfessionals.push({ professional, index, persisted });
    bridge.notify(persisted
      ? `${professional.name} sairá da equipe quando você salvar. O histórico ficará disponível na loja.`
      : `A criação de ${professional.name} foi removida do rascunho.`);
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
    root.querySelector(`[data-prospection-action="undo-delete-professional"][data-professional-id="${CSS.escape(professional.id)}"]`)?.focus();
  }

  function undoDeleteProfessional(storeId, professionalId) {
    const draft = configurationDraftFor(storeId);
    const removalIndex = draft?.removedProfessionals.findIndex(({ professional }) => professional.id === professionalId) ?? -1;
    if (!draft || removalIndex < 0) return;
    const [{ professional, index }] = draft.removedProfessionals.splice(removalIndex, 1);
    draft.deletedProfessionalIds = draft.deletedProfessionalIds.filter((id) => id !== professional.id);
    draft.professionals.splice(Math.min(index, draft.professionals.length), 0, professional);
    syncConfigurationDirty(draft);
    renderConfigurationDialog({ preserveSession: true });
    root.querySelector(`[data-prospection-action="delete-professional"][data-professional-id="${CSS.escape(professional.id)}"]`)?.focus();
    bridge.notify(`${professional.name} voltou para a equipe.`);
  }

  function updateConfigurationDraftFromInput(input) {
    const row = input.closest("[data-config-store]");
    const draft = configurationDraftFor(row?.dataset.configStore || "");
    if (!draft) return;
    if (input.closest("[data-prospection-category-form]")) {
      draft.pendingCategoryName = input.value;
    } else if (input.closest("[data-prospection-tag-form]")) {
      const categoryId = input.closest("[data-prospection-tag-form]")?.dataset.categoryId;
      const category = draft.categories.find((item) => item.id === categoryId);
      if (category) category.pendingTagName = input.value;
    } else if (input.closest("[data-prospection-professional-form]")) {
      draft.pendingProfessionalName = input.value;
    } else if (input.dataset.configSetting) {
      const field = input.dataset.configSetting;
      draft.settings[field] = input.type === "number" ? (input.value === "" ? "" : Number(input.value)) : input.value;
    } else if (input.matches("[data-config-category-name]")) {
      const categoryId = input.closest("[data-category-id]")?.dataset.categoryId;
      const category = draft.categories.find((item) => item.id === categoryId);
      if (category) category.name = input.value;
    } else if (input.matches("[data-config-tag-label]")) {
      const tagId = input.closest("[data-tag-id]")?.dataset.tagId;
      draft.categories.some((category) => {
        const tag = category.tags.find((item) => item.id === tagId);
        if (!tag) return false;
        tag.label = input.value;
        return true;
      });
    } else if (input.matches("[data-config-professional-name]")) {
      const professionalId = input.closest("[data-professional-id]")?.dataset.professionalId;
      const professional = draft.professionals.find((item) => item.id === professionalId);
      if (professional) professional.name = input.value;
    } else if (input.matches("[data-config-professional-active]")) {
      const professionalRow = input.closest("[data-professional-id]");
      const professional = draft.professionals.find((item) => item.id === professionalRow?.dataset.professionalId);
      if (professional) professional.active = input.checked;
      const status = professionalRow?.querySelector("[data-professional-status]");
      if (status) status.textContent = input.checked ? "Ativo" : "Inativo";
    } else return;
    syncConfigurationDirty(draft);
  }

  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if (form.id === "prospectForm") saveProspect(form);
    else if (form.id === "prospectionAttendanceFilters") applyAttendanceFilters(form);
    else if (form.id === "prospectionPurchaseForm") savePurchase(form);
    else if (form.id === "prospectionAnalysisFilters") applyAnalysisFilters(form);
    else if (form.id === "prospectionBonusFilters") applyBonusFilters(form);
    else if (form.matches("[data-prospection-category-form]")) saveCategory(form);
    else if (form.matches("[data-prospection-tag-form]")) addTag(form);
    else if (form.matches("[data-prospection-professional-form]")) addProfessional(form);
  });

  root.addEventListener("invalid", (event) => {
    if (event.target.name !== "professionalId") return;
    const form = event.target.closest("#prospectForm");
    if (!form) return;
    event.preventDefault();
    showProspectProfessionalError(form, "Selecione o profissional responsável pela prospecção.");
  }, true);

  root.addEventListener("toggle", (event) => {
    if (event.target.matches("[data-prospection-analysis-filter-panel]")) analysisFiltersOpen = event.target.open;
  }, true);

  root.addEventListener("input", (event) => {
    if (event.target.closest("[data-config-store]")) updateConfigurationDraftFromInput(event.target);
    if (event.target.matches('[data-analysis-record-filter][name="search"]')) {
      updateAnalysisRecordFilter(currentAnalysisContext(), event.target);
    }
    if (event.target.matches("[data-prospection-search]")) {
      listSearch = event.target.value;
      renderRecordList();
    }
    if (event.target.name === "phone") event.target.value = formatPhone(event.target.value);
    if (event.target.name === "cpf") event.target.value = formatCpf(event.target.value);
    if (event.target.type === "color" && event.target.closest(".prospection-color-control")) {
      const control = event.target.closest(".prospection-color-control");
      const code = control.querySelector("code");
      if (code) code.textContent = event.target.value.toUpperCase();
      const configRow = event.target.closest("[data-config-store]");
      if (event.target.name === "logoBackgroundColor") configRow?.querySelector(".prospection-account-icon.has-image")?.style.setProperty("--logo-background", event.target.value);
      if (event.target.name === "accentColor") configRow?.style.setProperty("--account-color", event.target.value);
    }
  });

  root.addEventListener("change", (event) => {
    if (event.target.name === "professionalId" && event.target.closest("#prospectForm")) {
      clearProspectProfessionalError(event.target.closest("#prospectForm"));
      return;
    }
    if (event.target.closest("[data-config-store]")) updateConfigurationDraftFromInput(event.target);
    if (event.target.matches("[data-analysis-record-filter]") && event.target.name !== "search") {
      updateAnalysisRecordFilter(currentAnalysisContext(), event.target);
      return;
    }
    if (event.target.matches("[data-prospection-import-file]")) {
      handleImportFile(event.target);
      return;
    }
    if (event.target.matches("[data-prospection-import-consent]")) {
      const confirmButton = root.querySelector('[data-prospection-action="confirm-import"]');
      if (confirmButton) confirmButton.disabled = !event.target.checked;
      return;
    }
    if (event.target.matches("[data-prospection-period]")) {
      if (event.target.closest("#prospectionListPanel")) {
        listPeriod = event.target.value;
        if (listPeriod === "custom" && !listStartDate && !listEndDate) {
          const today = new Date();
          listStartDate = formatDateInput(startOfMonth(today));
          listEndDate = formatDateInput(today);
        }
        filtersOpen = true;
        renderProspectListPanel({ focusSelector: listPeriod === "custom" ? "[data-prospection-list-start]" : "[data-prospection-period]", scrollTop: 0 });
      } else {
        dashboardPeriod = event.target.value;
        filtersOpen = false;
        closeDialogs();
        render();
      }
    }
    if (event.target.matches("[data-prospection-list-start]")) {
      listStartDate = event.target.value;
      if (listStartDate && listEndDate && listStartDate > listEndDate) listEndDate = listStartDate;
      renderProspectListPanel({ focusSelector: "[data-prospection-list-start]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-list-end]")) {
      listEndDate = event.target.value;
      if (listStartDate && listEndDate && listEndDate < listStartDate) listStartDate = listEndDate;
      renderProspectListPanel({ focusSelector: "[data-prospection-list-end]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-status]")) {
      listStatus = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-status]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-probability]")) {
      listProbability = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-probability]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-professional]")) {
      listProfessional = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-professional]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-tag]")) {
      listTag = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-tag]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-contact]")) {
      listContact = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-contact]", scrollTop: 0 });
    }
    if (event.target.matches("[data-prospection-sort]")) {
      listSort = event.target.value;
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: "[data-prospection-sort]", scrollTop: 0 });
    }
  });

  root.addEventListener("dragover", (event) => {
    const dropzone = event.target.closest(".prospection-import-dropzone");
    if (!dropzone) return;
    event.preventDefault();
    dropzone.classList.add("is-dragging");
  });

  root.addEventListener("dragleave", (event) => {
    const dropzone = event.target.closest(".prospection-import-dropzone");
    if (!dropzone || dropzone.contains(event.relatedTarget)) return;
    dropzone.classList.remove("is-dragging");
  });

  root.addEventListener("drop", (event) => {
    const dropzone = event.target.closest(".prospection-import-dropzone");
    if (!dropzone) return;
    event.preventDefault();
    dropzone.classList.remove("is-dragging");
    const input = dropzone.querySelector("[data-prospection-import-file]");
    const file = event.dataTransfer?.files?.[0];
    if (input && file) handleImportFile(input, file);
  });

  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-prospection-action]");
    if (!button) {
      if (event.target.matches("[data-prospection-analysis-records-dialog]")) {
        closeAnalysisRecordsDialog(currentAnalysisContext());
      } else if (event.target.classList.contains("prospection-unsaved-backdrop")) {
        finishConfigurationTransition(false);
      } else if (event.target.classList.contains("prospection-dialog-backdrop")) {
        if (importDraft?.status === "importing") bridge.notify("Aguarde a importação terminar.");
        else if (event.target.matches("[data-prospection-configuration-dialog]")) requestConfigurationTransition(() => forceCloseDialogs());
        else closeDialogs();
      }
      else if (filtersOpen && !event.target.closest(".filter-menu")) { filtersOpen = false; renderProspectListPanel(); }
      return;
    }
    const action = button.dataset.prospectionAction;
    const prospectId = button.dataset.prospectId || "";
    if (action === "close-dialog") {
      if (importDraft?.status === "importing") bridge.notify("Aguarde a importação terminar.");
      else if (button.closest("[data-prospection-configuration-dialog]")) requestConfigurationTransition(() => forceCloseDialogs());
      else closeDialogs();
    }
    else if (action === "toggle-theme") { document.querySelector("#themeToggle")?.click(); render(); }
    else if (action === "logout") requestConfigurationTransition(() => document.querySelector("#logoutButton")?.click());
    else if (action === "open-leads") await bridge.openLeadsForStore?.(button.dataset.storeId || "");
    else if (action === "manage-access") bridge.openStoreAccess?.(button.dataset.storeId || "");
    else if (action === "export-archive") exportArchivedProspections();
    else if (action === "toggle-filters") { filtersOpen = !filtersOpen; renderProspectListPanel({ focusSelector: '[data-prospection-action="toggle-filters"]' }); }
    else if (action === "close-list-filters") { filtersOpen = false; renderProspectListPanel({ focusSelector: '[data-prospection-action="toggle-filters"]' }); }
    else if (action === "clear-list-filters") {
      listPeriod = "today";
      listStartDate = "";
      listEndDate = "";
      listStatus = "all";
      listProbability = "all";
      listProfessional = "all";
      listTag = "all";
      listContact = "all";
      listSort = "recent";
      filtersOpen = true;
      renderProspectListPanel({ focusSelector: '[data-prospection-action="clear-list-filters"]', scrollTop: 0 });
    }
    else if (action === "set-list-mode") setListMode(button.dataset.listMode || "records");
    else if (action === "retry-attendances") await loadAttendanceOpportunities();
    else if (action === "load-more-attendances") await loadAttendanceOpportunities({ append: true });
    else if (action === "prefill-attendance") prefillProspectFromAttendance(button.dataset.attendanceId || "");
    else if (action === "review-duplicate-prospects") reviewDuplicateProspects(button.dataset.attendanceId || "");
    else if (action === "clear-form") { editingId = ""; prospectPrefill = null; render(); }
    else if (action === "select-agency") { selectedAgencyId = button.dataset.accountId; render(); }
    else if (action === "clear-agency") { selectedAgencyId = ""; render(); }
    else if (action === "select-store") {
      const storeId = button.dataset.accountId;
      if (!isLicensedStore(storeId)) bridge.notify("Prospecção não foi ativada para este cliente.", "error");
      else {
        selectedStoreId = storeId;
        editingId = "";
        prospectPrefill = null;
        listMode = "records";
        listSearch = "";
        listStatus = "all";
        listProbability = "all";
        listProfessional = "all";
        listTag = "all";
        listContact = "all";
        listSort = "recent";
        listPeriod = "today";
        listStartDate = "";
        listEndDate = "";
        filtersOpen = false;
        attendanceListRequest += 1;
        attendanceListState = createAttendanceListState(storeId);
        render();
      }
    }
    else if (action === "back-dashboard") {
      selectedStoreId = "";
      editingId = "";
      prospectPrefill = null;
      listMode = "records";
      attendanceListRequest += 1;
      attendanceListState = createAttendanceListState("");
      render();
    }
    else if (action === "open-store-analysis") openAnalysis(button.dataset.storeId);
    else if (action === "open-analysis") openAnalysis();
    else if (action === "open-store-bonus") openBonus(button.dataset.storeId);
    else if (action === "open-bonus") openBonus();
    else if (action === "retry-bonus") openBonus(bonusStoreId);
    else if (action === "open-configuration") openConfiguration(button.dataset.storeId || "");
    else if (action === "open-import") requestConfigurationTransition(() => openImportDialog(button.dataset.storeId || ""));
    else if (action === "return-configuration") openConfiguration(button.dataset.storeId || "");
    else if (action === "confirm-import") await executeBackupImport();
    else if (action === "save-configuration") await saveConfigurationDraft(button.dataset.storeId || "");
    else if (action === "cancel-configuration-exit") finishConfigurationTransition(false);
    else if (action === "discard-configuration-exit") {
      configurationSession = null;
      finishConfigurationTransition(true);
    }
    else if (action === "save-configuration-exit") {
      const exitButton = button;
      exitButton.disabled = true;
      exitButton.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>Salvando…';
      const saved = await saveAllDirtyConfigurations({ renderAfter: false });
      if (saved) {
        render();
        configurationSession = null;
        finishConfigurationTransition(true);
      } else {
        exitButton.disabled = false;
        exitButton.innerHTML = '<i class="fa-solid fa-check"></i>Salvar e sair';
      }
    }
    else if (action === "open-reports") openReports(button.dataset.storeId || "");
    else if (action === "apply-date-shortcut") applyDateShortcut(button.dataset.shortcutTarget || "analysis", button.dataset.shortcutValue || "this-month");
    else if (action === "set-analysis-period") setAnalysisPeriod(button.dataset.analysisPeriod || "monthly");
    else if (action === "select-analysis-professional") selectAnalysisProfessional(currentAnalysisContext(), button.dataset.professionalId || "all");
    else if (action === "clear-analysis-filters") clearAnalysisFilters(currentAnalysisContext());
    else if (action === "show-professional-records") {
      openAnalysisRecordsDialog(currentAnalysisContext(), button.dataset.professionalId || "all");
    }
    else if (action === "export-analysis") exportAnalysis(currentAnalysisContext());
    else if (action === "export-analysis-records") exportAnalysis(currentAnalysisContext(), analysisRecordFilters);
    else if (action === "hide-professional-records") {
      closeAnalysisRecordsDialog(currentAnalysisContext());
    }
    else if (action === "close-analysis-records") {
      closeAnalysisRecordsDialog(currentAnalysisContext());
    }
    else if (action === "clear-analysis-record-filters") resetAnalysisRecordFilters(currentAnalysisContext());
    else if (action === "export-report") exportReport(button.dataset.storeId || "");
    else if (action === "edit-prospect") { editingId = prospectId; prospectPrefill = null; render(); root.querySelector("#prospectForm")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    else if (action === "cancel-edit") { editingId = ""; prospectPrefill = null; render(); }
    else if (action === "toggle-returned") await setOutcome(prospectId, { returned: button.dataset.nextValue === "true" }, button.dataset.nextValue === "true" ? "Volta registrada" : "Volta removida");
    else if (action === "open-purchase") openPurchaseDialog(prospectId);
    else if (action === "unmark-purchased") openConfirmDialog({ title: "Remover esta compra?", message: "O valor, a OS e a bonificação vinculada serão removidos.", action: "confirm-unmark-purchased", id: prospectId });
    else if (action === "confirm-unmark-purchased") await setOutcome(prospectId, { purchased: false, closeDialog: true }, "Compra removida");
    else if (action === "confirm-delete") openConfirmDialog({ title: "Excluir esta prospecção?", message: "O registro e seus resultados serão removidos definitivamente.", action: "delete-prospect", id: prospectId });
    else if (action === "delete-prospect") await deleteProspect(prospectId);
    else if (action === "move-category") moveCategory(button.dataset.storeId, button.dataset.categoryId, button.dataset.direction);
    else if (action === "delete-category") deleteCategory(button.dataset.storeId, button.dataset.categoryId);
    else if (action === "move-tag") moveTag(button.dataset.storeId, button.dataset.categoryId, button.dataset.tagId, button.dataset.direction);
    else if (action === "delete-tag") deleteTag(button.dataset.storeId, button.dataset.categoryId, button.dataset.tagId);
    else if (action === "delete-professional") deleteProfessional(button.dataset.storeId, button.dataset.professionalId);
    else if (action === "undo-delete-professional") undoDeleteProfessional(button.dataset.storeId, button.dataset.professionalId);
    else if (action === "calendar-prev" || action === "calendar-next") {
      moveAnalysisCalendar(currentAnalysisContext(), action === "calendar-prev" ? -1 : 1);
    }
  });

  document.addEventListener("keydown", (event) => {
    const unsavedDialog = active ? root.querySelector(".prospection-unsaved-dialog") : null;
    if (unsavedDialog && event.key === "Tab") {
      const focusable = [...unsavedDialog.querySelectorAll("button:not([disabled])")];
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    } else if (active && event.key === "Escape" && root.querySelector(".prospection-unsaved-backdrop")) {
      finishConfigurationTransition(false);
    } else if (active && event.key === "Escape" && root.querySelector("[data-prospection-analysis-records-dialog]")) {
      closeAnalysisRecordsDialog(currentAnalysisContext());
    } else if (active && event.key === "Escape" && root.querySelector(".prospection-dialog-backdrop")) {
      if (importDraft?.status === "importing") bridge.notify("Aguarde a importação terminar.");
      else if (root.querySelector("[data-prospection-configuration-dialog]")) requestConfigurationTransition(() => forceCloseDialogs());
      else closeDialogs();
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (!active || !hasUnsavedConfiguration()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  window.addEventListener("resize", scheduleWorkspaceSizing);

  window.ProspectionsModule = {
    activate,
    deactivate,
    requestDeactivate,
    refreshContext,
    renderFatalError,
    renderEmbeddedAnalysis,
    destroyEmbeddedAnalysis,
    openClientConfiguration,
  };
})();
