-- Fila diaria: destinatario atual, somente data local atual e leases finitas.
-- Preserva as assinaturas v1 e todas as credenciais/capabilities de renovacao.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

create or replace function app_private.daily_report_recipient_active(
  p_store_id uuid,
  p_admin_user_id uuid,
  p_agency_user_id uuid
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.stores store_record
    join public.app_users administrator
      on administrator.id = store_record.admin_user_id
     and administrator.role::text = 'admin'
     and administrator.is_active
    join public.app_users agency
      on agency.id = p_agency_user_id
     and agency.admin_user_id = store_record.admin_user_id
     and agency.role::text = 'technician'
     and agency.is_active
    join app_private.store_agency_accesses access
      on access.store_id = store_record.id
     and access.admin_user_id = store_record.admin_user_id
     and access.agency_user_id = agency.id
     and access.is_active
    where store_record.id = p_store_id
      and store_record.admin_user_id = p_admin_user_id
      and store_record.is_active
  );
$$;
revoke all on function app_private.daily_report_recipient_active(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.lc_claim_daily_report_deliveries_v1(
  p_limit integer default 50
)
returns table(
  delivery_id uuid, endpoint text, p256dh text, auth text,
  content_encoding text, payload jsonb, attempt integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_setting record;
  v_report_date date;
  v_scheduled_today timestamptz;
  v_payload jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_now_ms bigint := floor(extract(epoch from now()) * 1000)::bigint;
begin
  -- Uma troca de conta pode reutilizar a subscription.id do mesmo aparelho.
  -- Entregas antigas nunca herdam o novo titular ou endpoint dessa inscricao.
  update app_private.daily_report_deliveries delivery
  set status = 'dead',
      locked_at = null,
      next_attempt_at = now(),
      last_error = case
        when delivery.report_local_date < pg_catalog.timezone(setting.time_zone, now())::date
          then 'Relatorio de data anterior encerrado; proximos envios seguem o dia atual.'
        when delivery.attempts >= 3
          then 'Limite de tentativas atingido apos expiracao do processamento.'
        else 'Destinatario ou assinatura sem vinculo ativo com esta loja.'
      end,
      updated_at = now()
  from app_private.daily_report_settings setting,
       app_private.web_push_subscriptions subscription
  where setting.store_id = delivery.store_id
    and setting.agency_user_id = delivery.agency_user_id
    and subscription.id = delivery.subscription_id
    and delivery.status in ('pending', 'failed', 'processing')
    and (
      delivery.report_local_date < pg_catalog.timezone(setting.time_zone, now())::date
      or not setting.enabled
      or not app_private.daily_report_recipient_active(setting.store_id, setting.admin_user_id, setting.agency_user_id)
      or subscription.user_id <> delivery.agency_user_id
      or subscription.admin_user_id <> setting.admin_user_id
      or subscription.revoked_at is not null
      or (subscription.expiration_time is not null and subscription.expiration_time <= v_now_ms)
      or (delivery.attempts >= 3 and (
        delivery.status <> 'processing'
        or delivery.locked_at < now() - interval '10 minutes'
      ))
    );

  update app_private.daily_report_deliveries delivery
  set status = 'failed',
      locked_at = null,
      next_attempt_at = now(),
      last_error = 'Tempo limite do processamento anterior excedido.',
      updated_at = now()
  where delivery.status = 'processing'
    and delivery.locked_at < now() - interval '10 minutes'
    and delivery.attempts < 3;

  for v_setting in
    select setting.*
    from app_private.daily_report_settings setting
    where setting.enabled
      and setting.next_run_at <= now()
      and app_private.daily_report_recipient_active(setting.store_id, setting.admin_user_id, setting.agency_user_id)
    order by setting.next_run_at, setting.store_id, setting.agency_user_id
    for update skip locked
    limit v_limit
  loop
    v_report_date := pg_catalog.timezone(v_setting.time_zone, now())::date;
    v_scheduled_today := (v_report_date + v_setting.report_time) at time zone v_setting.time_zone;

    -- Recuperar um agendamento antigo nao envia uma sequencia de dias velhos.
    -- Antes do horario local, aguarda hoje; depois dele, envia apenas hoje.
    if v_scheduled_today > now() then
      update app_private.daily_report_settings setting
      set next_run_at = v_scheduled_today, updated_at = now()
      where setting.store_id = v_setting.store_id
        and setting.agency_user_id = v_setting.agency_user_id;
      continue;
    end if;

    v_payload := app_private.build_daily_report_payload(
      v_setting.store_id, v_setting.admin_user_id, v_report_date, v_setting.time_zone
    );
    insert into app_private.daily_report_deliveries(
      store_id, agency_user_id, subscription_id, report_local_date, payload_snapshot
    )
    select v_setting.store_id, v_setting.agency_user_id, subscription.id,
      v_report_date, v_payload
    from app_private.web_push_subscriptions subscription
    where subscription.user_id = v_setting.agency_user_id
      and subscription.admin_user_id = v_setting.admin_user_id
      and subscription.revoked_at is null
      and (subscription.expiration_time is null or subscription.expiration_time > v_now_ms)
    on conflict(store_id, agency_user_id, subscription_id, report_local_date) do nothing;

    update app_private.daily_report_settings setting
    set next_run_at = app_private.daily_report_next_run(v_setting.report_time, v_setting.time_zone, now()),
        updated_at = now()
    where setting.store_id = v_setting.store_id
      and setting.agency_user_id = v_setting.agency_user_id;
  end loop;

  return query
  with claimable as (
    select delivery.id
    from app_private.daily_report_deliveries delivery
    join app_private.daily_report_settings setting
      on setting.store_id = delivery.store_id
     and setting.agency_user_id = delivery.agency_user_id
     and setting.enabled
    join app_private.web_push_subscriptions subscription
      on subscription.id = delivery.subscription_id
     and subscription.user_id = delivery.agency_user_id
     and subscription.admin_user_id = setting.admin_user_id
     and subscription.revoked_at is null
     and (subscription.expiration_time is null or subscription.expiration_time > v_now_ms)
    where delivery.status in ('pending', 'failed')
      and delivery.attempts < 3
      and delivery.next_attempt_at <= now()
      and delivery.report_local_date = pg_catalog.timezone(setting.time_zone, now())::date
      and app_private.daily_report_recipient_active(setting.store_id, setting.admin_user_id, setting.agency_user_id)
    order by delivery.next_attempt_at, delivery.created_at, delivery.id
    for update of delivery skip locked
    limit v_limit
  ), claimed as (
    update app_private.daily_report_deliveries delivery
    set status = 'processing', attempts = delivery.attempts + 1,
        locked_at = now(), updated_at = now()
    from claimable
    where delivery.id = claimable.id
    returning delivery.*
  )
  select claimed.id, subscription.endpoint, subscription.p256dh,
    subscription.auth, subscription.content_encoding,
    claimed.payload_snapshot, claimed.attempts::integer
  from claimed
  join app_private.web_push_subscriptions subscription on subscription.id = claimed.subscription_id
  order by claimed.created_at, claimed.id;
end;
$$;

create or replace function public.lc_complete_daily_report_delivery_v1(
  p_delivery_id uuid,
  p_succeeded boolean,
  p_permanent_failure boolean default false,
  p_http_status integer default null,
  p_error text default null
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_delivery record;
begin
  select delivery.*, setting.admin_user_id, setting.time_zone, setting.enabled as setting_enabled
  into v_delivery
  from app_private.daily_report_deliveries delivery
  join app_private.daily_report_settings setting
    on setting.store_id = delivery.store_id and setting.agency_user_id = delivery.agency_user_id
  where delivery.id = p_delivery_id and delivery.status = 'processing'
  for update of delivery;
  if not found then return false; end if;

  if not v_delivery.setting_enabled
    or not app_private.daily_report_recipient_active(v_delivery.store_id, v_delivery.admin_user_id, v_delivery.agency_user_id)
    or not exists (
      select 1 from app_private.web_push_subscriptions subscription
      where subscription.id = v_delivery.subscription_id
        and subscription.user_id = v_delivery.agency_user_id
        and subscription.admin_user_id = v_delivery.admin_user_id
        and subscription.revoked_at is null
        and (subscription.expiration_time is null
          or subscription.expiration_time > floor(extract(epoch from now()) * 1000)::bigint)
    ) then
    update app_private.daily_report_deliveries delivery
    set status = 'dead', locked_at = null, next_attempt_at = now(),
        last_error = 'Destinatario ou assinatura sem vinculo ativo com esta loja.', updated_at = now()
    where delivery.id = p_delivery_id;
    return false;
  end if;

  -- O erro pode pertencer ao endpoint anterior, atualizado enquanto o envio
  -- estava em curso. Repetir apenas hoje e dentro das tres tentativas impede
  -- revogar a inscricao nova sem criar um ciclo ilimitado por heartbeats.
  if p_permanent_failure is true and p_succeeded is not true
    and v_delivery.attempts < 3
    and v_delivery.report_local_date = pg_catalog.timezone(v_delivery.time_zone, now())::date
    and exists (
      select 1 from app_private.web_push_subscriptions subscription
      where subscription.id = v_delivery.subscription_id
        and subscription.user_id = v_delivery.agency_user_id
        and subscription.admin_user_id = v_delivery.admin_user_id
        and subscription.updated_at > v_delivery.locked_at
    ) then
    update app_private.daily_report_deliveries delivery
    set status = 'failed', locked_at = null, next_attempt_at = now(),
        last_http_status = p_http_status,
        last_error = 'Assinatura atualizada apos a tentativa; repetir com o cadastro atual.',
        updated_at = now()
    where delivery.id = p_delivery_id;
    return true;
  end if;

  update app_private.daily_report_deliveries delivery
  set status = case when p_succeeded is true then 'sent'
        when p_permanent_failure is true or v_delivery.attempts >= 3 then 'dead' else 'failed' end,
      sent_at = case when p_succeeded is true then now() else null end,
      locked_at = null,
      next_attempt_at = case
        when p_succeeded is true or p_permanent_failure is true or v_delivery.attempts >= 3 then now()
        else now() + pg_catalog.make_interval(mins => case v_delivery.attempts when 1 then 2 when 2 then 10 else 30 end)
      end,
      last_http_status = p_http_status,
      last_error = case when p_succeeded is true then null
        else left(coalesce(nullif(btrim(p_error), ''), 'Falha no envio Web Push.'), 500) end,
      updated_at = now()
  where delivery.id = p_delivery_id;

  if p_permanent_failure is true and p_succeeded is not true then
    update app_private.web_push_subscriptions subscription
    set revoked_at = coalesce(subscription.revoked_at, now()), updated_at = now()
    where subscription.id = v_delivery.subscription_id
      and subscription.user_id = v_delivery.agency_user_id
      and subscription.admin_user_id = v_delivery.admin_user_id
      -- Um 410 de uma tentativa anterior nao revoga uma inscricao recem-renovada.
      and subscription.updated_at <= v_delivery.locked_at;
  end if;
  return true;
end;
$$;

revoke all on function public.lc_claim_daily_report_deliveries_v1(integer)
  from public, anon, authenticated;
grant execute on function public.lc_claim_daily_report_deliveries_v1(integer) to service_role;
revoke all on function public.lc_complete_daily_report_delivery_v1(uuid, boolean, boolean, integer, text)
  from public, anon, authenticated;
grant execute on function public.lc_complete_daily_report_delivery_v1(uuid, boolean, boolean, integer, text) to service_role;

-- Status de assinatura usa a mesma validade efetiva da fila.
CREATE OR REPLACE FUNCTION public.lc_get_daily_report_settings_v1(p_session_token text, p_store_id uuid)
 RETURNS TABLE(store_id uuid, store_name text, agency_user_id uuid, agency_name text, enabled boolean, report_time time without time zone, time_zone text, has_active_subscription boolean, next_run_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session record;
begin
  select * into v_session
  from app_private.session_user(p_session_token);

  if not app_private.daily_report_store_allowed(
    v_session.admin_user_id,
    v_session.user_id,
    v_session.user_role,
    v_session.user_store_id,
    p_store_id
  ) then
    raise exception 'Loja nao encontrada ou sem permissao para notificacoes.';
  end if;

  return query
  select
    store_record.id,
    store_record.name,
    agency.id,
    agency.full_name,
    coalesce(setting.enabled, false),
    coalesce(setting.report_time, time '18:00'),
    coalesce(setting.time_zone, 'America/Sao_Paulo'),
    exists (
      select 1
      from app_private.web_push_subscriptions subscription
      where subscription.user_id = agency.id
        and subscription.revoked_at is null
        and subscription.admin_user_id = agency.admin_user_id
        and (subscription.expiration_time is null
          or subscription.expiration_time > floor(extract(epoch from now()) * 1000)::bigint)
    ),
    setting.next_run_at
  from public.stores store_record
  join app_private.store_agency_accesses access
    on access.store_id = store_record.id
   and access.admin_user_id = store_record.admin_user_id
   and access.is_active = true
  join public.app_users agency
    on agency.id = access.agency_user_id
   and agency.admin_user_id = access.admin_user_id
   and agency.role::text = 'technician'
   and agency.is_active = true
  left join app_private.daily_report_settings setting
    on setting.store_id = access.store_id
   and setting.agency_user_id = access.agency_user_id
  where store_record.id = p_store_id
    and store_record.admin_user_id = v_session.admin_user_id
    and store_record.is_active = true
    and (
      v_session.user_role::text <> 'technician'
      or agency.id = v_session.user_id
    )
  order by agency.full_name, agency.id;
end;
$function$;


CREATE OR REPLACE FUNCTION public.lc_save_daily_report_setting_v1(p_session_token text, p_store_id uuid, p_agency_user_id uuid, p_enabled boolean, p_report_time time without time zone, p_time_zone text)
 RETURNS TABLE(store_id uuid, agency_user_id uuid, enabled boolean, report_time time without time zone, time_zone text, has_active_subscription boolean, next_run_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session record;
  v_admin_user_id uuid;
  v_next_run_at timestamptz;
begin
  select * into v_session
  from app_private.session_user(p_session_token);

  if not app_private.daily_report_store_allowed(
    v_session.admin_user_id,
    v_session.user_id,
    v_session.user_role,
    v_session.user_store_id,
    p_store_id
  ) then
    raise exception 'Loja nao encontrada ou sem permissao para notificacoes.';
  end if;

  if v_session.user_role::text = 'technician'
     and p_agency_user_id is distinct from v_session.user_id then
    raise exception 'A agencia pode alterar somente o proprio relatorio.';
  end if;

  select access.admin_user_id
  into v_admin_user_id
  from app_private.store_agency_accesses access
  join public.app_users agency
    on agency.id = access.agency_user_id
   and agency.admin_user_id = access.admin_user_id
   and agency.role::text = 'technician'
   and agency.is_active = true
  where access.store_id = p_store_id
    and access.admin_user_id = v_session.admin_user_id
    and access.agency_user_id = p_agency_user_id
    and access.is_active = true;

  if not found then
    raise exception 'Agencia nao encontrada ou sem acesso ativo a esta loja.';
  end if;

  if p_enabled is null or p_report_time is null then
    raise exception 'Status e horario do relatorio sao obrigatorios.';
  end if;

  if not app_private.daily_report_valid_time_zone(p_time_zone) then
    raise exception 'Fuso do relatorio diario invalido.';
  end if;

  v_next_run_at := case
    when p_enabled then app_private.daily_report_next_run(
      p_report_time,
      p_time_zone,
      now()
    )
    else null
  end;

  insert into app_private.daily_report_settings (
    store_id,
    agency_user_id,
    admin_user_id,
    enabled,
    report_time,
    time_zone,
    next_run_at,
    updated_by,
    updated_at
  ) values (
    p_store_id,
    p_agency_user_id,
    v_admin_user_id,
    p_enabled,
    p_report_time,
    p_time_zone,
    v_next_run_at,
    v_session.user_id,
    now()
  )
  on conflict on constraint daily_report_settings_pkey do update
  set admin_user_id = excluded.admin_user_id,
      enabled = excluded.enabled,
      report_time = excluded.report_time,
      time_zone = excluded.time_zone,
      next_run_at = excluded.next_run_at,
      updated_by = excluded.updated_by,
      updated_at = now();

  return query
  select
    setting.store_id,
    setting.agency_user_id,
    setting.enabled,
    setting.report_time,
    setting.time_zone,
    exists (
      select 1
      from app_private.web_push_subscriptions subscription
      where subscription.user_id = setting.agency_user_id
        and subscription.revoked_at is null
        and subscription.admin_user_id = setting.admin_user_id
        and (subscription.expiration_time is null
          or subscription.expiration_time > floor(extract(epoch from now()) * 1000)::bigint)
    ),
    setting.next_run_at
  from app_private.daily_report_settings setting
  where setting.store_id = p_store_id
    and setting.agency_user_id = p_agency_user_id;
end;
$function$;


notify pgrst, 'reload schema';
commit;
