-- Recuperacao de um unico aparelho, sem guardar sessao no Service Worker.
-- A credencial aleatoria so permite atualizar a propria inscricao; nunca ler dados.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

alter table app_private.web_push_subscriptions
  add column if not exists renewal_token_hash text
  constraint web_push_subscriptions_renewal_hash_check
  check (renewal_token_hash is null or renewal_token_hash ~ '^[0-9a-f]{64}$');

-- Retoma somente o relatorio de hoje depois de recuperar um aparelho.
-- Nao altera o horario escolhido nem dispara historico acumulado.
create or replace function app_private.resume_daily_report_for_subscription(p_subscription_id uuid)
returns void language plpgsql volatile security definer set search_path = ''
as $$
begin
  with recoverable as (
    select delivery.id
    from app_private.daily_report_deliveries delivery
    join app_private.daily_report_settings setting
      on setting.store_id = delivery.store_id and setting.agency_user_id = delivery.agency_user_id
    join app_private.web_push_subscriptions subscription
      on subscription.id = delivery.subscription_id
     and subscription.user_id = setting.agency_user_id
     and subscription.admin_user_id = setting.admin_user_id
     and subscription.revoked_at is null
    where delivery.subscription_id = p_subscription_id
      and setting.enabled
      and delivery.status = 'dead' and delivery.last_http_status in (404, 410)
      and delivery.report_local_date = pg_catalog.timezone(setting.time_zone, now())::date
    for update of delivery skip locked
  )
  update app_private.daily_report_deliveries delivery
  set status = 'failed', attempts = 0, locked_at = null,
      next_attempt_at = now(), updated_at = now()
  from recoverable where delivery.id = recoverable.id;

  update app_private.daily_report_settings setting
  set next_run_at = now(), updated_at = now()
  from app_private.web_push_subscriptions subscription
  where subscription.id = p_subscription_id
    and subscription.user_id = setting.agency_user_id
    and subscription.admin_user_id = setting.admin_user_id
    and subscription.revoked_at is null and setting.enabled
    and setting.next_run_at > now()
    and setting.report_time <= pg_catalog.timezone(setting.time_zone, now())::time
    and not exists (
      select 1 from app_private.daily_report_deliveries delivery
      where delivery.store_id = setting.store_id
        and delivery.agency_user_id = setting.agency_user_id
        and delivery.subscription_id = subscription.id
        and delivery.report_local_date = pg_catalog.timezone(setting.time_zone, now())::date
    );
end;
$$;
revoke all on function app_private.resume_daily_report_for_subscription(uuid)
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.rpc_register_push_subscription_v1(p_session_token text, p_subscription jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session record;
  v_endpoint text;
  v_p256dh text;
  v_auth text;
  v_encoding text;
  v_expiration_time bigint;
  v_device jsonb;
  v_subscription_id uuid;
  v_renewal_token text := p_subscription->>'renewal_token';
  v_renewal_hash text;
  v_requires_resubscribe boolean;
begin
  select * into v_session
  from app_private.session_user(p_session_token);

  if pg_catalog.jsonb_typeof(p_subscription) <> 'object' then
    raise exception 'Assinatura de notificacao invalida.';
  end if;

  v_endpoint := nullif(left(btrim(p_subscription->>'endpoint'), 4096), '');
  v_p256dh := nullif(left(btrim(p_subscription#>>'{keys,p256dh}'), 512), '');
  v_auth := nullif(left(btrim(p_subscription#>>'{keys,auth}'), 256), '');
  v_encoding := coalesce(
    nullif(left(btrim(p_subscription->>'content_encoding'), 20), ''),
    'aes128gcm'
  );
  v_device := case
    when pg_catalog.jsonb_typeof(p_subscription->'device') = 'object'
      then p_subscription->'device'
    else '{}'::jsonb
  end;

  if coalesce(p_subscription->>'expiration_time', '') ~ '^[0-9]+$' then
    v_expiration_time := (p_subscription->>'expiration_time')::bigint;
  end if;

  if v_endpoint is null
     or v_endpoint !~ '^https://'
     or v_p256dh is null
     or v_auth is null
     or v_encoding not in ('aes128gcm', 'aesgcm') then
    raise exception 'Assinatura de notificacao incompleta ou invalida.';
  end if;

  if v_renewal_token is not null then
    if v_renewal_token !~ '^[0-9a-f]{64}$' then
      raise exception 'Credencial de renovacao invalida.';
    end if;
    v_renewal_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_renewal_token, 'UTF8')), 'hex');
  end if;

  select subscription.id, subscription.revoked_at is not null
  into v_subscription_id, v_requires_resubscribe
  from app_private.web_push_subscriptions subscription
  where subscription.endpoint = v_endpoint
  for update;
  if v_requires_resubscribe then
    -- Uma linha reativada no banco nao restaura um endpoint expirado no provedor.
    return pg_catalog.jsonb_build_object('success', false,
      'requires_resubscribe', true, 'subscription_id', v_subscription_id);
  end if;

  insert into app_private.web_push_subscriptions (
    user_id,
    admin_user_id,
    endpoint,
    p256dh,
    auth,
    content_encoding,
    expiration_time,
    device_metadata,
    renewal_token_hash,
    revoked_at,
    last_seen_at,
    updated_at
  ) values (
    v_session.user_id,
    v_session.admin_user_id,
    v_endpoint,
    v_p256dh,
    v_auth,
    v_encoding,
    v_expiration_time,
    v_device,
    v_renewal_hash,
    null,
    now(),
    now()
  )
  on conflict (endpoint) do update
  set user_id = excluded.user_id,
      admin_user_id = excluded.admin_user_id,
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      content_encoding = excluded.content_encoding,
      expiration_time = excluded.expiration_time,
      device_metadata = excluded.device_metadata,
      renewal_token_hash = case
        when excluded.renewal_token_hash is not null then excluded.renewal_token_hash
        when app_private.web_push_subscriptions.user_id = excluded.user_id
         and app_private.web_push_subscriptions.admin_user_id = excluded.admin_user_id
          then app_private.web_push_subscriptions.renewal_token_hash
        else null
      end,
      revoked_at = null,
      last_seen_at = now(),
      updated_at = now()
  returning id into v_subscription_id;

  perform app_private.resume_daily_report_for_subscription(v_subscription_id);
  return pg_catalog.jsonb_build_object(
    'success', true,
    'subscription_id', v_subscription_id
  );
end;
$function$;


CREATE OR REPLACE FUNCTION app_private.rpc_unregister_push_subscription_v1(p_session_token text, p_endpoint text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session record;
  v_count integer;
begin
  select * into v_session
  from app_private.session_user(p_session_token);

  update app_private.web_push_subscriptions subscription
  set revoked_at = now(),
      renewal_token_hash = null,
      updated_at = now()
  where subscription.user_id = v_session.user_id
    and subscription.endpoint = nullif(left(btrim(p_endpoint), 4096), '');

  get diagnostics v_count = row_count;
  return pg_catalog.jsonb_build_object('success', true, 'revoked', v_count);
end;
$function$;


create or replace function app_private.rpc_renew_push_subscription_v1(
  p_subscription_id uuid,
  p_renewal_token text,
  p_subscription jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current app_private.web_push_subscriptions%rowtype;
  v_endpoint text := p_subscription->>'endpoint';
  v_p256dh text := p_subscription#>>'{keys,p256dh}';
  v_auth text := p_subscription#>>'{keys,auth}';
  v_encoding text := coalesce(p_subscription->>'content_encoding', 'aes128gcm');
  v_expiration bigint;
  v_hash text;
begin
  if p_subscription_id is null or p_renewal_token is null
     or p_renewal_token !~ '^[0-9a-f]{64}$'
     or pg_catalog.jsonb_typeof(p_subscription) is distinct from 'object'
     or v_endpoint is null or v_endpoint !~ '^https://[^/?#@]+/'
     or pg_catalog.length(v_endpoint) > 4096
     or coalesce(pg_catalog.length(v_p256dh), 0) not between 20 and 512
     or coalesce(pg_catalog.length(v_auth), 0) not between 8 and 256
     or v_encoding not in ('aes128gcm', 'aesgcm') then
    return pg_catalog.jsonb_build_object('success', false);
  end if;
  if p_subscription->>'expiration_time' is not null then
    if p_subscription->>'expiration_time' !~ '^[0-9]{1,16}$' then
      return pg_catalog.jsonb_build_object('success', false);
    end if;
    v_expiration := (p_subscription->>'expiration_time')::bigint;
    if v_expiration <= pg_catalog.date_part('epoch', pg_catalog.now()) * 1000 then
      return pg_catalog.jsonb_build_object('success', false);
    end if;
  end if;

  -- Lock serializa renovacao, troca de conta e opt-out. Um opt-out sempre
  -- invalida a credencial, inclusive quando o provedor ja retornou 410.
  select subscription.* into v_current
  from app_private.web_push_subscriptions subscription
  where subscription.id = p_subscription_id
  for update;
  v_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_renewal_token, 'UTF8')), 'hex');
  if not found or v_current.renewal_token_hash is distinct from v_hash
     or not exists (
       select 1 from public.app_users owner
       join public.app_users admin on admin.id = owner.admin_user_id and admin.is_active
       where owner.id = v_current.user_id
         and owner.admin_user_id = v_current.admin_user_id
         and owner.role::text = 'technician' and owner.is_active
     )
     -- Renovacao do navegador conserva o provedor. A capability nao pode
     -- redirecionar o worker para um servidor arbitrario.
     or pg_catalog.substring(v_endpoint, '^https://([^/]+)')
        is distinct from pg_catalog.substring(v_current.endpoint, '^https://([^/]+)') then
    return pg_catalog.jsonb_build_object('success', false);
  end if;

  if v_current.revoked_at is not null and v_endpoint = v_current.endpoint then
    return pg_catalog.jsonb_build_object('success', false, 'requires_resubscribe', true);
  end if;

  begin
    update app_private.web_push_subscriptions
    set endpoint = v_endpoint, p256dh = v_p256dh, auth = v_auth,
        content_encoding = v_encoding, expiration_time = v_expiration,
        revoked_at = null, last_seen_at = now(), updated_at = now()
    where id = v_current.id;
  exception when unique_violation then
    -- Nunca transfere a inscricao de outro aparelho/conta pela capability.
    return pg_catalog.jsonb_build_object('success', false);
  end;
  perform app_private.resume_daily_report_for_subscription(v_current.id);
  return pg_catalog.jsonb_build_object('success', true, 'subscription_id', v_current.id);
end;
$$;

create or replace function public.lc_register_push_subscription_v1(p_session_token text, p_subscription jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$select app_private.rpc_register_push_subscription_v1(p_session_token, p_subscription)$$;

create or replace function public.lc_unregister_push_subscription_v1(p_session_token text, p_endpoint text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$select app_private.rpc_unregister_push_subscription_v1(p_session_token, p_endpoint)$$;

create or replace function public.lc_renew_push_subscription_v1(p_subscription_id uuid, p_renewal_token text, p_subscription jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$select app_private.rpc_renew_push_subscription_v1(p_subscription_id, p_renewal_token, p_subscription)$$;

revoke all on function app_private.rpc_register_push_subscription_v1(text, jsonb),
  app_private.rpc_unregister_push_subscription_v1(text, text),
  app_private.rpc_renew_push_subscription_v1(uuid, text, jsonb),
  public.lc_register_push_subscription_v1(text, jsonb),
  public.lc_unregister_push_subscription_v1(text, text),
  public.lc_renew_push_subscription_v1(uuid, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function app_private.rpc_register_push_subscription_v1(text, jsonb),
  app_private.rpc_unregister_push_subscription_v1(text, text),
  app_private.rpc_renew_push_subscription_v1(uuid, text, jsonb),
  public.lc_register_push_subscription_v1(text, jsonb),
  public.lc_unregister_push_subscription_v1(text, text),
  public.lc_renew_push_subscription_v1(uuid, text, jsonb)
  to anon, authenticated, service_role;

comment on column app_private.web_push_subscriptions.renewal_token_hash is
  'SHA-256 de capability aleatoria de 256 bits por aparelho. Nula apos desativacao explicita. Sem sessao, dados comerciais ou permissao de leitura.';
notify pgrst, 'reload schema';
commit;
