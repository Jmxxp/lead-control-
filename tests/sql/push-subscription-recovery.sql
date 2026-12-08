-- QA transacional de recuperacao Web Push: somente local/staging isolado.
-- Fixtures sinteticas; nenhuma notificacao/requisicao externa; ROLLBACK final.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_catalog.set_config('app.legal_gate_bypass', 'on', true);

create function pg_temp.assert_push_recovery(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is distinct from true then
    raise exception 'QA Push Recovery: %', p_message;
  end if;
end;
$$;

do $push_recovery_qa$
declare
  v_suffix text := replace(extensions.gen_random_uuid()::text, '-', '');
  v_admin uuid := extensions.gen_random_uuid();
  v_other_admin uuid := extensions.gen_random_uuid();
  v_owner uuid := extensions.gen_random_uuid();
  v_other_owner uuid := extensions.gen_random_uuid();
  v_store uuid := extensions.gen_random_uuid();
  v_delivery uuid := extensions.gen_random_uuid();
  v_old_delivery uuid := extensions.gen_random_uuid();
  v_session text := 'qa-push-session-' || extensions.gen_random_uuid()::text;
  v_other_session text := 'qa-push-session-' || extensions.gen_random_uuid()::text;
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_other_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash text;
  v_endpoint text;
  v_other_endpoint text;
  v_id uuid;
  v_other_id uuid;
  v_old_id uuid;
  v_subscription jsonb;
  v_candidate jsonb;
  v_result jsonb;
  v_before jsonb;
  v_case record;
  v_expected_error boolean;
  v_completed boolean;
  v_today date := timezone('America/Sao_Paulo', now())::date;
begin
  v_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');
  v_endpoint := 'https://push.example.test/qa-' || v_suffix || '/device-a';
  v_other_endpoint := 'https://push.example.test/qa-' || v_suffix || '/device-b';
  v_subscription := jsonb_build_object(
    'endpoint', v_endpoint,
    'keys', jsonb_build_object('p256dh', 'B' || repeat('A', 86), 'auth', repeat('A', 22)),
    'content_encoding', 'aes128gcm',
    'expiration_time', ((extract(epoch from now()) + 86400) * 1000)::bigint,
    'device', jsonb_build_object('label', 'Aparelho sintetico QA'),
    'renewal_token', v_token
  );

  -- O produto tem um unico Admin. As duas agencias ficam no mesmo tenant.
  v_admin := coalesce((select id from public.app_users where role::text = 'admin' and is_active limit 1), v_admin);
  if not exists(select 1 from public.app_users where id = v_admin) then
    insert into public.app_users(id, nick, nick_key, password_hash, full_name, role, is_active)
    values(v_admin, 'qa-push-admin-' || v_suffix, 'qa-push-admin-' || v_suffix, 'qa-hash-not-used', 'QA Push Admin', 'admin', true);
  end if;
  v_other_admin := v_admin;
  insert into public.app_users(id, nick, nick_key, password_hash, full_name, role, admin_user_id, store_limit, is_active)
  values
    (v_owner, 'qa-push-agency-' || v_suffix, 'qa-push-agency-' || v_suffix, 'qa-hash-not-used', 'QA Push Agency', 'technician', v_admin, 5, true),
    (v_other_owner, 'qa-push-agency-b-' || v_suffix, 'qa-push-agency-b-' || v_suffix, 'qa-hash-not-used', 'QA Push Agency B', 'technician', v_other_admin, 5, true);
  insert into public.app_sessions(user_id, token_hash, expires_at)
  values
    (v_owner, encode(extensions.digest(v_session, 'sha256'), 'hex'), now() + interval '1 hour'),
    (v_other_owner, encode(extensions.digest(v_other_session, 'sha256'), 'hex'), now() + interval '1 hour');

  -- Wrappers invoker + helpers privados definer sao o contrato deliberado.
  perform pg_temp.assert_push_recovery(not exists(
    select 1 from pg_catalog.pg_proc proc
    where proc.oid in (
      'public.lc_register_push_subscription_v1(text,jsonb)'::regprocedure,
      'public.lc_unregister_push_subscription_v1(text,text)'::regprocedure,
      'public.lc_renew_push_subscription_v1(uuid,text,jsonb)'::regprocedure
    ) and proc.prosecdef
  ), 'wrappers publicos precisam ser SECURITY INVOKER');
  perform pg_temp.assert_push_recovery(not exists(
    select 1 from pg_catalog.pg_proc proc
    where proc.oid in (
      'app_private.rpc_register_push_subscription_v1(text,jsonb)'::regprocedure,
      'app_private.rpc_unregister_push_subscription_v1(text,text)'::regprocedure,
      'app_private.rpc_renew_push_subscription_v1(uuid,text,jsonb)'::regprocedure
    ) and not proc.prosecdef
  ), 'helpers precisam executar autorizacao interna');
  perform pg_temp.assert_push_recovery(
    has_function_privilege('anon', 'public.lc_renew_push_subscription_v1(uuid,text,jsonb)', 'EXECUTE')
    and has_function_privilege('anon', 'app_private.rpc_renew_push_subscription_v1(uuid,text,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'app_private.resume_daily_report_for_subscription(uuid)', 'EXECUTE')
    and not has_table_privilege('anon', 'app_private.web_push_subscriptions', 'SELECT')
    and not has_table_privilege('anon', 'app_private.web_push_subscriptions', 'UPDATE'),
    'anon precisa da RPC estreita sem leitura/escrita direta da tabela');
  perform pg_temp.assert_push_recovery(not exists(
    select 1 from pg_catalog.pg_proc proc,
      lateral pg_catalog.aclexplode(coalesce(proc.proacl, pg_catalog.acldefault('f', proc.proowner))) privilege
    where proc.oid in (
      'app_private.rpc_register_push_subscription_v1(text,jsonb)'::regprocedure,
      'app_private.rpc_unregister_push_subscription_v1(text,text)'::regprocedure,
      'app_private.rpc_renew_push_subscription_v1(uuid,text,jsonb)'::regprocedure,
      'public.lc_register_push_subscription_v1(text,jsonb)'::regprocedure,
      'public.lc_unregister_push_subscription_v1(text,text)'::regprocedure,
      'public.lc_renew_push_subscription_v1(uuid,text,jsonb)'::regprocedure
    ) and privilege.grantee = 0 and privilege.privilege_type = 'EXECUTE'
  ), 'EXECUTE nao deve ficar aberto a PUBLIC');

  execute 'set local role anon';
  v_expected_error := false;
  begin
    perform 1 from app_private.web_push_subscriptions limit 1;
  exception when insufficient_privilege then v_expected_error := true;
  end;
  v_result := public.lc_register_push_subscription_v1(v_session, v_subscription);
  execute 'reset role';
  perform pg_temp.assert_push_recovery(v_expected_error, 'SELECT direto como anon deve falhar');
  perform pg_temp.assert_push_recovery((v_result->>'success')::boolean, 'registro anon com sessao valida falhou');
  v_id := (v_result->>'subscription_id')::uuid;
  perform pg_temp.assert_push_recovery(exists(
    select 1 from app_private.web_push_subscriptions subscription
    where subscription.id = v_id and subscription.user_id = v_owner
      and subscription.admin_user_id = v_admin and subscription.renewal_token_hash = v_hash
      and subscription.renewal_token_hash <> v_token
      and strpos(to_jsonb(subscription)::text, v_token) = 0
  ), 'somente SHA-256 da capability deve ser persistido');
  perform pg_temp.assert_push_recovery(strpos(v_result::text, v_token) = 0,
    'resposta de registro nao deve devolver credenciais');
  v_result := public.lc_register_push_subscription_v1(v_session, v_subscription - 'renewal_token');
  perform pg_temp.assert_push_recovery((v_result->>'subscription_id')::uuid = v_id and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and renewal_token_hash = v_hash
  ), 'registro legado da mesma conta nao deve apagar o hash de endpoint ativo');

  -- HTTP 410 real no fluxo SQL, sem chamar qualquer provedor.
  insert into public.stores(id, admin_user_id, name, nick, nick_key)
  values(v_store, v_admin, 'QA Push Store', 'qa-push-store-' || v_suffix, 'qa-push-store-' || v_suffix);
  insert into app_private.store_agency_accesses(store_id, admin_user_id, agency_user_id, is_active, created_by)
  values(v_store, v_admin, v_owner, true, v_admin);
  insert into app_private.daily_report_settings(store_id, agency_user_id, admin_user_id, enabled, report_time, time_zone, next_run_at)
  values(v_store, v_owner, v_admin, true, time '00:00', 'America/Sao_Paulo', now() + interval '1 day');
  insert into app_private.daily_report_deliveries(
    id, store_id, agency_user_id, subscription_id, report_local_date,
    payload_snapshot, status, attempts, locked_at
  ) values(v_delivery, v_store, v_owner, v_id, v_today, '{}'::jsonb, 'processing', 1, now());
  insert into app_private.daily_report_deliveries(
    id, store_id, agency_user_id, subscription_id, report_local_date,
    payload_snapshot, status, attempts, last_http_status
  ) values(v_old_delivery, v_store, v_owner, v_id, v_today - 1, '{}'::jsonb, 'dead', 3, 410);
  execute 'set local role service_role';
  v_completed := public.lc_complete_daily_report_delivery_v1(v_delivery, false, true, 410, 'Expiracao sintetica QA');
  execute 'reset role';
  perform pg_temp.assert_push_recovery(v_completed and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and revoked_at is not null and renewal_token_hash = v_hash
  ), '410 deve revogar endpoint sem destruir a capability de recuperacao');
  update public.app_sessions set expires_at = now() - interval '1 second' where user_id = v_owner;
  v_expected_error := false;
  begin
    perform 1 from app_private.session_user(v_session);
  exception when invalid_authorization_specification then v_expected_error := true;
  end;
  perform pg_temp.assert_push_recovery(v_expected_error, 'fixture precisa ter sessao expirada');
  execute 'set local role anon';
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_subscription - 'renewal_token');
  execute 'reset role';
  perform pg_temp.assert_push_recovery(v_result->>'success' = 'false' and v_result->>'requires_resubscribe' = 'true' and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and revoked_at is not null
  ), 'renovar o mesmo endpoint expirado deve pedir nova inscricao no navegador');

  v_candidate := (v_subscription - 'renewal_token') || jsonb_build_object(
    'endpoint', v_endpoint || '-renewed',
    'keys', jsonb_build_object('p256dh', 'B' || repeat('C', 86), 'auth', repeat('C', 22)));
  execute 'set local role anon';
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  execute 'reset role';
  perform pg_temp.assert_push_recovery((v_result->>'success')::boolean and (v_result->>'subscription_id')::uuid = v_id,
    'capability valida precisa recuperar o aparelho sem sessao');
  perform pg_temp.assert_push_recovery(exists(
    select 1 from app_private.web_push_subscriptions
    where id = v_id and user_id = v_owner and admin_user_id = v_admin
      and endpoint = v_candidate->>'endpoint' and revoked_at is null
      and renewal_token_hash = v_hash and p256dh = v_candidate#>>'{keys,p256dh}'
  ), 'renovacao precisa conservar ID/proprietario e atualizar as chaves');
  perform pg_temp.assert_push_recovery(exists(
    select 1 from app_private.daily_report_deliveries
    where id = v_delivery and status in ('pending', 'failed') and attempts = 0 and next_attempt_at <= now()
  ) and exists(
    select 1 from app_private.daily_report_deliveries where id = v_old_delivery and status = 'dead' and attempts = 3
  ), 'recuperacao apos horario precisa reabrir somente o 410 de hoje, sem backlog de ontem');
  execute 'set local role anon';
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  execute 'reset role';
  perform pg_temp.assert_push_recovery((v_result->>'success')::boolean and (
    select count(*) from app_private.web_push_subscriptions where user_id = v_owner
  ) = 1, 'repetir renovacao nao pode duplicar o aparelho');

  v_result := public.lc_register_push_subscription_v1(v_other_session,
    v_subscription || jsonb_build_object('endpoint', v_other_endpoint, 'renewal_token', v_other_token));
  v_other_id := (v_result->>'subscription_id')::uuid;
  select to_jsonb(subscription) into strict v_before from app_private.web_push_subscriptions subscription where id = v_id;
  for v_case in select * from(values
    (v_id, null::text, v_candidate),
    (v_id, 'invalid', v_candidate),
    (v_id, v_other_token, v_candidate),
    (null::uuid, v_token, v_candidate),
    (extensions.gen_random_uuid(), v_token, v_candidate),
    (v_other_id, v_token, v_candidate),
    (v_id, v_token, null::jsonb),
    (v_id, v_token, '[]'::jsonb),
    (v_id, v_token, v_candidate || '{"endpoint":"http://push.example.test/insecure"}'::jsonb),
    (v_id, v_token, v_candidate || '{"endpoint":"https://other-provider.example.test/new"}'::jsonb),
    (v_id, v_token, v_candidate || '{"endpoint":"https://push.example.test@other.example.test/new"}'::jsonb),
    (v_id, v_token, v_candidate || jsonb_build_object('endpoint', v_other_endpoint)),
    (v_id, v_token, v_candidate || '{"keys":{"p256dh":"short","auth":"short"}}'::jsonb),
    (v_id, v_token, v_candidate || '{"content_encoding":"invalid"}'::jsonb),
    (v_id, v_token, v_candidate || '{"expiration_time":1}'::jsonb)
  ) cases(id, token, payload) loop
    execute 'set local role anon';
    v_result := public.lc_renew_push_subscription_v1(v_case.id, v_case.token, v_case.payload);
    execute 'reset role';
    perform pg_temp.assert_push_recovery(v_result = '{"success":false}'::jsonb,
      'ID, token, provedor ou payload invalido precisa falhar sem revelar dados');
    perform pg_temp.assert_push_recovery(exists(
      select 1 from app_private.web_push_subscriptions subscription where id = v_id and to_jsonb(subscription) = v_before
    ), 'falha de renovacao nao pode alterar o aparelho');
  end loop;

  -- Opt-out explicito deve limpar o hash mesmo se o worker ja marcou 410.
  update public.app_sessions set expires_at = now() + interval '1 hour' where user_id = v_owner;
  update app_private.web_push_subscriptions set revoked_at = now() where id = v_id;
  execute 'set local role anon';
  v_result := public.lc_unregister_push_subscription_v1(v_session, v_candidate->>'endpoint');
  execute 'reset role';
  perform pg_temp.assert_push_recovery((v_result->>'revoked')::integer = 1 and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and revoked_at is not null and renewal_token_hash is null
  ), 'opt-out de endpoint ja revogado precisa apagar a capability');
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  perform pg_temp.assert_push_recovery(v_result = '{"success":false}'::jsonb, 'token antigo nao pode desfazer opt-out');
  v_result := public.lc_register_push_subscription_v1(v_session, v_candidate);
  perform pg_temp.assert_push_recovery(v_result->>'success' = 'false' and v_result->>'requires_resubscribe' = 'true' and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and revoked_at is not null and renewal_token_hash is null
  ), 'registro legado nao pode reativar endpoint revogado; deve exigir nova inscricao do navegador');

  -- Uma nova inscricao, criada pelo navegador autenticado, tem outro endpoint.
  v_old_id := v_id;
  v_candidate := v_candidate || jsonb_build_object('endpoint', v_endpoint || '-fresh');
  v_result := public.lc_register_push_subscription_v1(v_session,
    v_candidate || jsonb_build_object('renewal_token', v_token));
  v_id := (v_result->>'subscription_id')::uuid;
  perform pg_temp.assert_push_recovery((v_result->>'success')::boolean and v_id <> v_old_id and exists(
    select 1 from app_private.daily_report_settings
    where store_id = v_store and agency_user_id = v_owner and enabled and next_run_at <= now()
  ), 'novo aparelho apos horario precisa agendar o resumo de hoje');
  update public.app_users set is_active = false where id = v_owner;
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  perform pg_temp.assert_push_recovery(v_result = '{"success":false}'::jsonb, 'agencia inativa nao pode renovar');
  update public.app_users set is_active = true where id = v_owner;
  update public.app_users set is_active = false where id = v_admin;
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  perform pg_temp.assert_push_recovery(v_result = '{"success":false}'::jsonb, 'admin inativo nao pode renovar');
  update public.app_users set is_active = true where id = v_admin;
  -- Transferencia autenticada do endpoint nao pode herdar o token antigo.
  execute 'set local role anon';
  v_result := public.lc_register_push_subscription_v1(v_other_session, v_candidate);
  execute 'reset role';
  perform pg_temp.assert_push_recovery((v_result->>'subscription_id')::uuid = v_id and exists(
    select 1 from app_private.web_push_subscriptions
    where id = v_id and user_id = v_other_owner and admin_user_id = v_other_admin and renewal_token_hash is null
  ), 'troca de conta precisa apagar capability do proprietario anterior');
  v_result := public.lc_renew_push_subscription_v1(v_id, v_token, v_candidate);
  perform pg_temp.assert_push_recovery(v_result = '{"success":false}'::jsonb, 'token do antigo dono nao pode renovar');
  v_result := public.lc_register_push_subscription_v1(v_other_session,
    v_candidate || jsonb_build_object('renewal_token', v_other_token));
  v_result := public.lc_renew_push_subscription_v1(v_id, v_other_token, v_candidate);
  perform pg_temp.assert_push_recovery((v_result->>'success')::boolean, 'capability nova precisa funcionar para dono atual');
  v_result := public.lc_unregister_push_subscription_v1(v_session, v_candidate->>'endpoint');
  perform pg_temp.assert_push_recovery(v_result->>'revoked' = '0' and exists(
    select 1 from app_private.web_push_subscriptions where id = v_id and revoked_at is null and renewal_token_hash is not null
  ), 'opt-out do dono anterior nao pode desativar aparelho transferido');
  raise notice 'QA Push Recovery: hash, ACL, anon, 410, sessao expirada, hoje, opt-out, idempotencia e isolamento aprovados.';
end;
$push_recovery_qa$;
rollback;
