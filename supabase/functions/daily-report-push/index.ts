import "@supabase/functions-js/edge-runtime.d.ts";
import webpush from "web-push";

type Delivery = {
  delivery_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  content_encoding: "aes128gcm" | "aesgcm";
  payload: {
    store_id: string;
    store_name: string;
    report_date: string;
    revenue_cents: number | string;
    prospections: number | string;
    converted_prospections: number | string;
    attendances?: number | string;
    sales?: number | string;
    conversion_rate?: number | string;
    url?: string;
  };
  attempt: number;
};

type DeliveryResult = {
  succeeded: boolean;
  permanent: boolean;
  status: number | null;
  error: string | null;
};

type CompletedDelivery = DeliveryResult & { completed: boolean };
type PushOptions = {
  TTL: number;
  urgency: "normal";
  contentEncoding: "aes128gcm" | "aesgcm";
  timeout: number;
};
type WorkerDependencies = {
  getEnv: (name: string) => string | undefined;
  fetch: typeof fetch;
  setVapidDetails: (
    subject: string,
    publicKey: string,
    privateKey: string,
  ) => void;
  sendNotification: (
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: PushOptions,
  ) => Promise<{ statusCode?: number }>;
  logError: (message: string) => void;
  rpcTimeoutMs: number;
};

const PUSH_TIMEOUT_MS = 10_000;
const RPC_TIMEOUT_MS = 8_000;
const CLAIM_LIMIT = 20;
const SEND_CONCURRENCY = 5;

function deliveryFailure(error: unknown): DeliveryResult {
  const rawStatus = (error as { statusCode?: unknown })?.statusCode ??
    (error as { status?: unknown })?.status;
  const statusValue = Number(rawStatus);
  const status = Number.isInteger(statusValue) && statusValue >= 100 &&
      statusValue <= 599
    ? statusValue
    : null;
  // Authentication, rate limits and network failures do not expire a device.
  const permanent = status === 404 || status === 410;
  return {
    succeeded: false,
    permanent,
    status,
    error: permanent
      ? "A assinatura do aparelho expirou ou foi removida."
      : "O provedor Web Push recusou temporariamente o envio.",
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function constantTimeEqual(left: string, right: string) {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let difference = leftBytes.length ^ rightBytes.length;

  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] || 0) ^ (rightBytes[index] || 0);
  }

  return difference === 0;
}

function asSafeNumber(value: number | string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatCurrencyFromCents(value: number | string | undefined) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(asSafeNumber(value) / 100);
}

function formatPercent(value: number | string | undefined) {
  const formatted = new Intl.NumberFormat("pt-BR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(asSafeNumber(value));
  return formatted.trim() || "0";
}

function reportConversionRate(report: Delivery["payload"]) {
  const explicitRate = Number(report.conversion_rate);
  if (Number.isFinite(explicitRate)) {
    return Math.min(100, Math.max(0, explicitRate));
  }

  const attendances = Math.max(0, Math.trunc(asSafeNumber(report.attendances)));
  const sales = Math.max(0, Math.trunc(asSafeNumber(report.sales)));
  if (!attendances) return 0;
  return Math.min(100, (sales / attendances) * 100);
}

function pluralizeProspections(value: number) {
  return `${value} ${value === 1 ? "prospecção" : "prospecções"}`;
}

function buildNotification(delivery: Delivery) {
  const report = delivery.payload || ({} as Delivery["payload"]);
  const prospections = Math.max(
    0,
    Math.trunc(asSafeNumber(report.prospections)),
  );
  const storeName = String(report.store_name || "Loja").trim() || "Loja";
  const reportDate = String(report.report_date || "");

  return JSON.stringify({
    title: `Resumo diário · ${storeName}`,
    body: `${formatCurrencyFromCents(report.revenue_cents)} vendidos · ${
      pluralizeProspections(prospections)
    } · ${formatPercent(reportConversionRate(report))}% de conversão`,
    icon: "./assets/icons/app-icon-192.png",
    badge: "./assets/icons/favicon-32.png",
    tag: `daily-report-${report.store_id}-${reportDate}`,
    renotify: false,
    data: {
      url: report.url || "./?module=attendances",
      storeId: report.store_id,
      reportDate,
    },
  });
}

async function serviceRpc<T>(
  baseUrl: string,
  serviceRoleKey: string,
  functionName: string,
  args: Record<string, unknown>,
  dependencies: Pick<WorkerDependencies, "fetch" | "rpcTimeoutMs">,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    dependencies.rpcTimeoutMs,
  );
  try {
    const response = await dependencies.fetch(
      `${baseUrl.replace(/\/$/, "")}/rest/v1/rpc/${functionName}`,
      {
        method: "POST",
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(args),
        signal: controller.signal,
      },
    );

    const rawBody = await response.text();
    if (!response.ok) {
      let message = `RPC ${functionName} falhou (${response.status}).`;
      try {
        const parsed = JSON.parse(rawBody);
        message = String(parsed?.message || parsed?.hint || message);
      } catch {
        // Nao inclui resposta arbitraria do servidor nos logs.
      }
      throw new Error(message);
    }

    return (rawBody ? JSON.parse(rawBody) : null) as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function completeDelivery(
  baseUrl: string,
  serviceRoleKey: string,
  deliveryId: string,
  result: DeliveryResult,
  dependencies: WorkerDependencies,
) {
  return await serviceRpc<boolean>(
    baseUrl,
    serviceRoleKey,
    "lc_complete_daily_report_delivery_v1",
    {
      p_delivery_id: deliveryId,
      p_succeeded: result.succeeded,
      p_permanent_failure: result.permanent,
      p_http_status: result.status,
      p_error: result.error,
    },
    dependencies,
  );
}

async function sendDelivery(
  delivery: Delivery,
  baseUrl: string,
  serviceRoleKey: string,
  dependencies: WorkerDependencies,
): Promise<CompletedDelivery> {
  let result: DeliveryResult;

  try {
    const response = await dependencies.sendNotification(
      {
        endpoint: delivery.endpoint,
        keys: {
          p256dh: delivery.p256dh,
          auth: delivery.auth,
        },
      },
      buildNotification(delivery),
      {
        TTL: 60 * 60 * 12,
        urgency: "normal",
        contentEncoding: delivery.content_encoding || "aes128gcm",
        timeout: PUSH_TIMEOUT_MS,
      },
    );
    result = {
      succeeded: true,
      permanent: false,
      status: response.statusCode || 201,
      error: null,
    };
  } catch (error) {
    result = deliveryFailure(error);
  }

  try {
    const completed = await completeDelivery(
      baseUrl,
      serviceRoleKey,
      delivery.delivery_id,
      result,
      dependencies,
    );
    return { ...result, completed: completed === true };
  } catch {
    // A failed acknowledgement must not prevent the other claimed deliveries
    // from being processed. The queue lease handles recovery; never resend here.
    dependencies.logError("daily-report-push: falha ao confirmar uma entrega.");
    return { ...result, completed: false };
  }
}

function createHandler(overrides: Partial<WorkerDependencies> = {}) {
  const dependencies: WorkerDependencies = {
    getEnv: (name) => Deno.env.get(name),
    fetch: globalThis.fetch,
    setVapidDetails: (...args) => webpush.setVapidDetails(...args),
    sendNotification: (...args) => webpush.sendNotification(...args),
    logError: (message) => console.error(message),
    rpcTimeoutMs: RPC_TIMEOUT_MS,
    ...overrides,
  };
  return async function handleRequest(request: Request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Método não permitido." }, 405);
    }

    const expectedSecret = dependencies.getEnv("DAILY_REPORT_CRON_SECRET") ||
      "";
    const receivedSecret = request.headers.get("x-cron-secret") || "";
    if (
      expectedSecret.length < 32 ||
      !constantTimeEqual(receivedSecret, expectedSecret)
    ) {
      return jsonResponse({ error: "Não autorizado." }, 401);
    }

    const baseUrl = dependencies.getEnv("SUPABASE_URL") || "";
    const serviceRoleKey = dependencies.getEnv("SUPABASE_SERVICE_ROLE_KEY") ||
      "";
    const vapidPublicKey = dependencies.getEnv("VAPID_PUBLIC_KEY") || "";
    const vapidPrivateKey = dependencies.getEnv("VAPID_PRIVATE_KEY") || "";
    const vapidSubject = dependencies.getEnv("VAPID_SUBJECT") ||
      "mailto:suporte@example.com";

    if (!baseUrl || !serviceRoleKey || !vapidPublicKey || !vapidPrivateKey) {
      return jsonResponse({ error: "Configuração do worker incompleta." }, 503);
    }

    try {
      dependencies.setVapidDetails(
        vapidSubject,
        vapidPublicKey,
        vapidPrivateKey,
      );
      const deliveries = await serviceRpc<Delivery[]>(
        baseUrl,
        serviceRoleKey,
        "lc_claim_daily_report_deliveries_v1",
        { p_limit: CLAIM_LIMIT },
        dependencies,
      );
      if (!Array.isArray(deliveries)) {
        throw new Error("Fila de envios inválida.");
      }

      let sent = 0;
      let failed = 0;
      let unconfirmed = 0;
      for (
        let index = 0;
        index < deliveries.length;
        index += SEND_CONCURRENCY
      ) {
        const batch = deliveries.slice(index, index + SEND_CONCURRENCY);
        const results = await Promise.all(
          batch.map((delivery) =>
            sendDelivery(delivery, baseUrl, serviceRoleKey, dependencies)
          ),
        );
        sent += results.filter((result) =>
          result.succeeded && result.completed
        ).length;
        failed += results.filter((result) =>
          !result.succeeded && result.completed
        ).length;
        unconfirmed += results.filter((result) => !result.completed).length;
      }

      return jsonResponse({
        ok: unconfirmed === 0,
        claimed: deliveries.length,
        sent,
        failed,
        unconfirmed,
      }, unconfirmed ? 503 : 200);
    } catch {
      dependencies.logError(
        "daily-report-push: falha ao processar a fila de envios.",
      );
      return jsonResponse({
        error: "Não foi possível processar o relatório diário.",
      }, 500);
    }
  };
}

const handleRequest = createHandler();

if (import.meta.main) Deno.serve(handleRequest);

export {
  asSafeNumber,
  buildNotification,
  constantTimeEqual,
  createHandler,
  deliveryFailure,
  formatCurrencyFromCents,
  formatPercent,
  handleRequest,
  reportConversionRate,
};
