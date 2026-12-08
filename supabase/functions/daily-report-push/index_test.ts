import {
  buildNotification,
  constantTimeEqual,
  createHandler,
  deliveryFailure,
  formatCurrencyFromCents,
  formatPercent,
  handleRequest,
  reportConversionRate,
} from "./index.ts";

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test("compara o segredo sem aceitar prefixos ou tamanhos diferentes", () => {
  assert(
    constantTimeEqual("segredo-completo", "segredo-completo"),
    "segredos iguais deveriam passar",
  );
  assert(
    !constantTimeEqual("segredo", "segredo-completo"),
    "prefixo nao pode passar",
  );
  assert(
    !constantTimeEqual("segredo-completo", "segredo-alterado"),
    "valor diferente nao pode passar",
  );
});

Deno.test("formata centavos como moeda brasileira", () => {
  const formatted = formatCurrencyFromCents(476000);
  assert(formatted.includes("4.760,00"), `moeda inesperada: ${formatted}`);
});

Deno.test("monta notificacao transparente com as tres metricas", () => {
  const payload = JSON.parse(buildNotification({
    delivery_id: "delivery-1",
    endpoint: "https://push.example.test/1",
    p256dh: "key",
    auth: "auth",
    content_encoding: "aes128gcm",
    attempt: 1,
    payload: {
      store_id: "store-1",
      store_name: "Ótica Centro",
      report_date: "2026-09-09",
      revenue_cents: 476000,
      prospections: 12,
      converted_prospections: 4,
      attendances: 5,
      sales: 2,
      conversion_rate: 40,
      url: "./?module=attendances",
    },
  }));

  assert(payload.title === "Resumo diário · Ótica Centro", "titulo incorreto");
  assert(payload.body.includes("4.760,00"), "faturamento ausente");
  assert(payload.body.includes("12 prospecções"), "prospeccoes ausentes");
  assert(
    payload.body.includes("40% de conversão"),
    "conversao de atendimentos ausente",
  );
  assert(payload.data.storeId === "store-1", "loja ausente");
});

Deno.test("calcula conversao sobre todos os atendimentos quando a taxa nao vier no payload", () => {
  const conversionRate = reportConversionRate({
    store_id: "store-1",
    store_name: "Ótica Centro",
    report_date: "2026-09-12",
    revenue_cents: 0,
    prospections: 7,
    converted_prospections: 6,
    attendances: 31,
    sales: 27,
  });

  assert(
    Math.abs(conversionRate - (27 / 31) * 100) < 0.001,
    "base de atendimentos incorreta",
  );
  assert(
    formatPercent(conversionRate) === "87,1",
    "percentual brasileiro incorreto",
  );
});

Deno.test("notificacao sem atendimentos sempre exibe zero antes do percentual", () => {
  const payload = JSON.parse(buildNotification({
    delivery_id: "delivery-empty",
    endpoint: "https://push.example.test/empty",
    p256dh: "key",
    auth: "auth",
    content_encoding: "aes128gcm",
    attempt: 1,
    payload: {
      store_id: "store-1",
      store_name: "Ótica Centro",
      report_date: "2026-09-13",
      revenue_cents: 0,
      prospections: 0,
      converted_prospections: 0,
      attendances: 0,
      sales: 0,
    },
  }));

  assert(
    payload.body.includes("0% de conversão"),
    `percentual vazio: ${payload.body}`,
  );
});

Deno.test("worker recusa chamada sem o segredo do agendador", async () => {
  const response = await handleRequest(
    new Request("https://example.test", { method: "POST" }),
  );
  assert(response.status === 401, `status inesperado: ${response.status}`);
});

const TEST_SECRET = "worker-test-secret-with-at-least-32-characters";

function delivery(id = "delivery-1") {
  return {
    delivery_id: id,
    endpoint: `https://push.example.test/${id}`,
    p256dh: "device-public-key",
    auth: "device-auth-key",
    content_encoding: "aes128gcm" as const,
    attempt: 1,
    payload: {
      store_id: "store-1",
      store_name: "Ótica Centro",
      report_date: "2026-11-30",
      revenue_cents: 15000,
      prospections: 0,
      converted_prospections: 0,
    },
  };
}

function request() {
  return new Request("https://worker.example.test", {
    method: "POST",
    headers: { "x-cron-secret": TEST_SECRET },
  });
}

function environment(name: string) {
  return ({
    DAILY_REPORT_CRON_SECRET: TEST_SECRET,
    SUPABASE_URL: "https://db.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    VAPID_PUBLIC_KEY: "test-vapid-public-key",
    VAPID_PRIVATE_KEY: "test-vapid-private-key",
    VAPID_SUBJECT: "mailto:support@example.test",
  } as Record<string, string>)[name];
}

Deno.test("somente 404 e 410 invalidam uma assinatura", () => {
  for (const status of [400, 401, 403, 408, 413, 429, 500, 502, 503, 504]) {
    const result = deliveryFailure({ statusCode: status });
    assert(
      !result.succeeded && !result.permanent,
      `${status} não pode revogar o aparelho`,
    );
    assert(result.status === status, `status ${status} perdido`);
  }
  for (const status of [404, 410]) {
    assert(
      deliveryFailure({ statusCode: status }).permanent,
      `${status} deve expirar o endpoint`,
    );
  }
  assert(
    deliveryFailure(new Error("socket timeout")).status === null,
    "timeout não é HTTP 0",
  );
  assert(
    !deliveryFailure(new Error("socket timeout")).permanent,
    "timeout não revoga a assinatura",
  );
  assert(
    deliveryFailure({ status: "429" }).status === 429,
    "status alternativo deve ser lido",
  );
});

Deno.test("envia a data do snapshot com TTL e timeout explícitos e confirma o sucesso", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let notifications = 0;
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {},
    logError() {},
    fetch(input, init) {
      assert(
        init?.signal instanceof AbortSignal,
        "RPC precisa ter sinal de timeout",
      );
      const name = String(input).split("/").pop() || "";
      const args = JSON.parse(String(init?.body));
      calls.push({ name, args });
      return Promise.resolve(
        new Response(JSON.stringify(
          name === "lc_claim_daily_report_deliveries_v1" ? [delivery()] : true,
        )),
      );
    },
    sendNotification(subscription, payload, options) {
      notifications += 1;
      assert(
        subscription.endpoint === delivery().endpoint,
        "endpoint alterado",
      );
      assert(
        options.timeout === 10_000,
        "envio não pode aguardar rede indefinidamente",
      );
      assert(
        options.TTL === 43_200 && options.contentEncoding === "aes128gcm",
        "opções Web Push alteradas",
      );
      const notification = JSON.parse(payload);
      assert(
        notification.data.reportDate === "2026-11-30",
        "worker não deve recalcular a data do relatório",
      );
      assert(
        notification.tag.endsWith("2026-11-30"),
        "deduplicação deve usar a data do snapshot",
      );
      return Promise.resolve({ statusCode: 202 });
    },
  });
  const response = await handler(request());
  const body = await response.json();
  assert(
    response.status === 200 && body.sent === 1 && body.unconfirmed === 0,
    "sucesso não confirmado",
  );
  assert(
    notifications === 1 && calls.length === 2,
    "uma entrega requer um envio e uma confirmação",
  );
  assert(
    calls[0].args.p_limit === 20,
    "claim deve caber no limite de execução do worker",
  );
  assert(
    calls[1].args.p_succeeded === true && calls[1].args.p_http_status === 202,
    "status real do provedor perdido",
  );
});

Deno.test("falhas temporárias chegam à fila sem revogar assinaturas nem expor dados do provedor", async () => {
  const statuses = [401, 403, 404, 410, 429, 503];
  const completions: Array<Record<string, unknown>> = [];
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {},
    logError() {},
    fetch(input, init) {
      if (String(input).endsWith("lc_claim_daily_report_deliveries_v1")) {
        return Promise.resolve(
          new Response(
            JSON.stringify(statuses.map((status) => delivery(String(status)))),
          ),
        );
      }
      completions.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("true"));
    },
    sendNotification(subscription) {
      return Promise.reject({
        statusCode: Number(subscription.endpoint.split("/").pop()),
        body: "provider-private-response-not-for-logs",
      });
    },
  });
  const response = await handler(request());
  const body = await response.json();
  assert(
    response.status === 200 && body.failed === statuses.length,
    "fila deve receber todas as falhas",
  );
  for (const completion of completions) {
    const status = Number(completion.p_http_status);
    assert(
      completion.p_permanent_failure === (status === 404 || status === 410),
      `revogação incorreta: ${status}`,
    );
    assert(
      !String(completion.p_error).includes("private-response"),
      "resposta sensível do provedor exposta",
    );
  }
});

Deno.test("falha em uma confirmação e confirmação tardia não abortam os lotes seguintes", async () => {
  let active = 0;
  let maxActive = 0;
  const sent = new Set<string>();
  const completed = new Set<string>();
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {},
    logError() {},
    fetch(input, init) {
      if (String(input).endsWith("lc_claim_daily_report_deliveries_v1")) {
        return Promise.resolve(
          new Response(
            JSON.stringify(
              Array.from({ length: 20 }, (_, i) => delivery(String(i))),
            ),
          ),
        );
      }
      const args = JSON.parse(String(init?.body));
      completed.add(args.p_delivery_id);
      if (args.p_delivery_id === "0") {
        return Promise.resolve(
          new Response('{"message":"private rpc response"}', { status: 503 }),
        );
      }
      return Promise.resolve(
        new Response(args.p_delivery_id === "5" ? "false" : "true"),
      );
    },
    async sendNotification(subscription) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      sent.add(subscription.endpoint);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      active -= 1;
      return { statusCode: 201 };
    },
  });
  const response = await handler(request());
  const body = await response.json();
  assert(
    response.status === 503 && !body.ok,
    "confirmações pendentes não podem aparecer como sucesso completo",
  );
  assert(
    body.sent === 18 && body.unconfirmed === 2,
    "RPC false/erro não podem contar como envio confirmado",
  );
  assert(
    sent.size === 20 && completed.size === 20,
    "uma falha não pode abandonar os outros clientes",
  );
  assert(
    maxActive === 5,
    "concorrência deve permanecer limitada a cinco envios",
  );
});

Deno.test("RPC de claim interrompe a espera por timeout sem iniciar envios", async () => {
  let aborted = false;
  let sent = 0;
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {},
    logError() {},
    rpcTimeoutMs: 5,
    fetch(_input, init) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        }, { once: true });
      });
    },
    sendNotification() {
      sent += 1;
      return Promise.resolve({ statusCode: 201 });
    },
  });
  const response = await handler(request());
  assert(
    response.status === 500 && aborted && sent === 0,
    "claim travado deve ser interrompido",
  );
});

Deno.test("timeout de confirmação não repete o envio nem abandona as outras entregas", async () => {
  const sent = new Set<string>();
  let confirmations = 0;
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {},
    logError() {},
    rpcTimeoutMs: 5,
    fetch(input, init) {
      if (String(input).endsWith("lc_claim_daily_report_deliveries_v1")) {
        return Promise.resolve(
          new Response(JSON.stringify([delivery("1"), delivery("2")])),
        );
      }
      confirmations += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    },
    sendNotification(subscription) {
      sent.add(subscription.endpoint);
      return Promise.resolve({ statusCode: 201 });
    },
  });
  const response = await handler(request());
  const body = await response.json();
  assert(
    response.status === 503 && body.unconfirmed === 2,
    "confirmações precisam voltar à recuperação da fila",
  );
  assert(
    sent.size === 2 && confirmations === 2,
    "worker não pode reenviar após falha de confirmação",
  );
});

Deno.test("VAPID inválido é tratado antes de reservar entregas", async () => {
  let claimed = false;
  const handler = createHandler({
    getEnv: environment,
    setVapidDetails() {
      throw new Error("invalid private signing key");
    },
    logError(message) {
      assert(
        !message.includes("private signing key"),
        "erro sensível não deve ir aos logs",
      );
    },
    fetch() {
      claimed = true;
      return Promise.resolve(new Response("[]"));
    },
  });
  const response = await handler(request());
  assert(
    response.status === 500 && !claimed,
    "configuração inválida não pode reservar a fila",
  );
});
