-- LOCAL/STAGING ISOLADO. Fixtures inteiramente sinteticas; nenhuma rede ou Push.
-- Credenciais de transporte/capability/sessao sao geradas em memoria e nunca
-- retornadas ou escritas em logs. ROLLBACK elimina todas as fixtures.
begin;
set local statement_timeout = '120s';
select set_config('app.legal_gate_bypass', 'on', true);
-- Simula a coluna aditiva da migracao independente de renovacao.
alter table app_private.web_push_subscriptions add column if not exists renewal_token_hash text;

do $daily_queue_qa$
declare
  v_admin uuid := gen_random_uuid();
  v_agency uuid := gen_random_uuid();
  v_other_agency uuid := gen_random_uuid();
  v_store uuid := gen_random_uuid();
  v_inactive_store uuid := gen_random_uuid();
  v_subscription uuid := gen_random_uuid();
  v_delivery uuid;
  v_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_hash text := encode(gen_random_bytes(32),'hex');
  v_today date := timezone('America/Sao_Paulo',now())::date;
  v_count integer;
  v_attempt integer;
  v_status text;
  v_bool boolean;
  v_expected boolean;
  v_payload jsonb;
  v_snapshot jsonb;
  v_next timestamptz;
  v_future_today timestamptz;
begin
  insert into public.app_users(id,nick,nick_key,password_hash,full_name,role,is_active)
  values(v_admin,'qa-daily-'||v_admin,'qa-daily-'||v_admin,'not-used','QA Daily Admin','admin',true);
  insert into public.app_users(id,nick,nick_key,password_hash,full_name,role,admin_user_id,is_active,store_limit,prospection_store_limit)
  values
    (v_agency,'qa-daily-'||v_agency,'qa-daily-'||v_agency,'not-used','QA Daily Agency','technician',v_admin,true,3,3),
    (v_other_agency,'qa-daily-'||v_other_agency,'qa-daily-'||v_other_agency,'not-used','QA Other Agency','technician',v_admin,true,3,3);
  insert into public.stores(id,admin_user_id,name,nick,nick_key,is_active,attendance_enabled)
  values
    (v_store,v_admin,'QA Daily Store','qa-daily-'||v_store,'qa-daily-'||v_store,true,true),
    (v_inactive_store,v_admin,'QA Inactive Store','qa-daily-'||v_inactive_store,'qa-daily-'||v_inactive_store,true,true);
  insert into app_private.store_agency_accesses(store_id,admin_user_id,agency_user_id,is_active,created_by)
  values(v_store,v_admin,v_agency,true,v_admin),(v_inactive_store,v_admin,v_agency,true,v_admin);
  update public.stores set is_active=false where id=v_inactive_store;
  insert into app_private.web_push_subscriptions(id,user_id,admin_user_id,endpoint,p256dh,auth,renewal_token_hash)
  values(v_subscription,v_agency,v_admin,concat('https','://',gen_random_uuid(),'.invalid'),
    encode(gen_random_bytes(40),'hex'),encode(gen_random_bytes(16),'hex'),v_hash);
  insert into app_private.daily_report_settings(store_id,agency_user_id,admin_user_id,enabled,report_time,time_zone,next_run_at)
  values
    (v_store,v_agency,v_admin,true,time '00:00','America/Sao_Paulo',now()-interval '1 minute'),
    (v_inactive_store,v_agency,v_admin,true,time '00:00','America/Sao_Paulo',now()-interval '1 minute');
  insert into public.app_sessions(user_id,token_hash,expires_at)
  values(v_agency,encode(extensions.digest(v_token::bytea,'sha256'),'hex'),now()+interval '1 hour');

  -- UI usa custom session via role anon, sem SELECT em tabelas privadas.
  execute 'set local role anon';
  select has_active_subscription into v_bool from public.lc_get_daily_report_settings_v1(v_token,v_store);
  execute 'reset role';
  if not v_bool then raise exception 'QA Daily: assinatura valida ausente no status.'; end if;
  update app_private.web_push_subscriptions set expiration_time=(extract(epoch from now()-interval '1 hour')*1000)::bigint where id=v_subscription;
  execute 'set local role anon';
  select has_active_subscription into v_bool from public.lc_get_daily_report_settings_v1(v_token,v_store);
  select has_active_subscription into v_expected from public.lc_save_daily_report_setting_v1(v_token,v_store,v_agency,true,time '00:00','America/Sao_Paulo');
  execute 'reset role';
  if v_bool or v_expected then raise exception 'QA Daily: assinatura expirada indicada como ativa.'; end if;
  update app_private.web_push_subscriptions set expiration_time=null where id=v_subscription;
  update public.app_sessions set expires_at=now()-interval '1 hour' where user_id=v_agency;
  update app_private.daily_report_settings set next_run_at=now()-interval '1 minute' where store_id=v_store;

  -- Mesmo sem sessao valida, dia sem vendas produz um unico relatorio.
  -- A loja inativa no mesmo lote nao interrompe a loja valida.
  select count(*),max(delivery_id::text)::uuid into v_count,v_delivery from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>1 then raise exception 'QA Daily: dia zero ou lote com loja inativa incorreto.'; end if;
  select payload_snapshot into v_payload from app_private.daily_report_deliveries where id=v_delivery;
  if (v_payload->>'revenue_cents')::bigint<>0 or (v_payload->>'attendances')::bigint<>0
    or (v_payload->>'sales')::bigint<>0 or (v_payload->>'report_date')::date<>v_today then
    raise exception 'QA Daily: payload zero/data local incorreto.';
  end if;
  if not public.lc_complete_daily_report_delivery_v1(v_delivery,true,false,201,null)
    or public.lc_complete_daily_report_delivery_v1(v_delivery,true,false,201,null) then
    raise exception 'QA Daily: conclusao nao e idempotente.';
  end if;
  if app_private.daily_report_next_run(time '18:00','America/Sao_Paulo',timestamptz '2026-12-05 21:00:01+00')
    <>timestamptz '2026-12-06 21:00:00+00' then
    raise exception 'QA Daily: domingo/SP nao foi agendado.';
  end if;

  -- A assinatura pode mudar de dono no login de outra conta no aparelho.
  update app_private.daily_report_deliveries set status='pending',attempts=0,locked_at=null,next_attempt_at=now() where id=v_delivery;
  update app_private.web_push_subscriptions set user_id=v_other_agency where id=v_subscription;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 or (select status from app_private.daily_report_deliveries where id=v_delivery)<>'dead' then
    raise exception 'QA Daily: fila antiga entregue ao novo titular.';
  end if;
  update app_private.web_push_subscriptions set user_id=v_agency where id=v_subscription;

  -- Agencia inativa, acesso removido e tenant inativo nunca recebem a fila.
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now() where id=v_delivery;
  update public.app_users set is_active=false where id=v_agency;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: agencia inativa recebeu.'; end if;
  update public.app_users set is_active=true where id=v_agency;
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now() where id=v_delivery;
  update app_private.store_agency_accesses set is_active=false where store_id=v_store and agency_user_id=v_agency;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: acesso removido recebeu.'; end if;
  update app_private.store_agency_accesses set is_active=true where store_id=v_store and agency_user_id=v_agency;
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now() where id=v_delivery;
  update public.app_users set is_active=false where id=v_admin;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: tenant inativo recebeu.'; end if;
  update public.app_users set is_active=true where id=v_admin;

  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now() where id=v_delivery;
  update app_private.web_push_subscriptions set expiration_time=(extract(epoch from now()-interval '1 hour')*1000)::bigint where id=v_subscription;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: assinatura expirada recebeu.'; end if;
  update app_private.web_push_subscriptions set expiration_time=null where id=v_subscription;

  -- Nenhuma recuperacao manda backlog de datas antigas.
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now(),report_local_date=v_today-1 where id=v_delivery;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 or (select status from app_private.daily_report_deliveries where id=v_delivery)<>'dead' then
    raise exception 'QA Daily: backlog antigo foi enviado.';
  end if;
  delete from app_private.daily_report_deliveries where id=v_delivery;
  update app_private.daily_report_settings set report_time=time '23:59:59.999999',next_run_at=now()-interval '7 days' where store_id=v_store;
  v_future_today := (v_today+time '23:59:59.999999') at time zone 'America/Sao_Paulo';
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  select next_run_at into v_next from app_private.daily_report_settings where store_id=v_store and agency_user_id=v_agency;
  if v_count<>0 or v_next<>v_future_today then raise exception 'QA Daily: catchup enviou antes do horario de hoje.'; end if;
  update app_private.daily_report_settings set report_time=time '00:00',next_run_at=now()-interval '7 days' where store_id=v_store;
  select count(*),max(delivery_id::text)::uuid into v_count,v_delivery from public.lc_claim_daily_report_deliveries_v1(50);
  select payload_snapshot into v_snapshot from app_private.daily_report_deliveries where id=v_delivery;
  select next_run_at into v_next from app_private.daily_report_settings where store_id=v_store and agency_user_id=v_agency;
  if v_count<>1 or (v_snapshot->>'report_date')::date<>v_today or v_next<=now() then
    raise exception 'QA Daily: catchup nao retomou apenas hoje.';
  end if;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: duplicou entrega do mesmo dia.'; end if;

  -- Lease expirada recupera tentativas disponiveis e encerra a ultima.
  update app_private.daily_report_deliveries set locked_at=now()-interval '11 minutes' where id=v_delivery;
  select count(*),max(attempt) into v_count,v_attempt from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>1 or v_attempt<>2 or (select payload_snapshot from app_private.daily_report_deliveries where id=v_delivery)<>v_snapshot then
    raise exception 'QA Daily: lease recuperada mudou tentativa/snapshot.';
  end if;
  perform public.lc_complete_daily_report_delivery_v1(v_delivery,false,false,503,'QA transiente');
  select status,next_attempt_at into v_status,v_next from app_private.daily_report_deliveries where id=v_delivery;
  if v_status<>'failed' or v_next<>now()+interval '10 minutes' then raise exception 'QA Daily: retry transiente incorreto.'; end if;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 then raise exception 'QA Daily: ignorou backoff.'; end if;
  update app_private.daily_report_deliveries set next_attempt_at=now()-interval '1 second' where id=v_delivery;
  select count(*),max(attempt) into v_count,v_attempt from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>1 or v_attempt<>3 then raise exception 'QA Daily: ultima tentativa incorreta.'; end if;
  update app_private.daily_report_deliveries set locked_at=now()-interval '11 minutes' where id=v_delivery;
  select count(*) into v_count from public.lc_claim_daily_report_deliveries_v1(50);
  if v_count<>0 or (select status from app_private.daily_report_deliveries where id=v_delivery)<>'dead' then
    raise exception 'QA Daily: ultima lease permaneceu presa.';
  end if;

  -- 410 revoga apenas a mesma inscricao antiga e preserva capability hash.
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now(),locked_at=null where id=v_delivery;
  update app_private.web_push_subscriptions set updated_at=now()-interval '1 hour' where id=v_subscription;
  perform count(*) from public.lc_claim_daily_report_deliveries_v1(50);
  if not public.lc_complete_daily_report_delivery_v1(v_delivery,false,true,410,'QA gone') then raise exception 'QA Daily: gone nao concluido.'; end if;
  if (select revoked_at is null or renewal_token_hash<>v_hash from app_private.web_push_subscriptions where id=v_subscription) then
    raise exception 'QA Daily: gone nao revogou ou destruiu capability.';
  end if;
  update app_private.web_push_subscriptions set revoked_at=null,updated_at=now()-interval '1 hour' where id=v_subscription;
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now(),locked_at=null where id=v_delivery;
  perform count(*) from public.lc_claim_daily_report_deliveries_v1(50);
  update app_private.web_push_subscriptions set user_id=v_other_agency where id=v_subscription;
  if public.lc_complete_daily_report_delivery_v1(v_delivery,false,true,410,'QA stale owner')
    or (select revoked_at is not null from app_private.web_push_subscriptions where id=v_subscription) then
    raise exception 'QA Daily: 410 antigo revogou o novo titular.';
  end if;
  update app_private.web_push_subscriptions set user_id=v_agency,updated_at=now()-interval '1 hour' where id=v_subscription;
  update app_private.daily_report_deliveries set status='pending',attempts=0,next_attempt_at=now(),locked_at=null where id=v_delivery;
  perform count(*) from public.lc_claim_daily_report_deliveries_v1(50);
  update app_private.web_push_subscriptions set updated_at=now()+interval '1 second' where id=v_subscription;
  perform public.lc_complete_daily_report_delivery_v1(v_delivery,false,true,410,'QA stale endpoint');
  if (select revoked_at is not null or renewal_token_hash<>v_hash from app_private.web_push_subscriptions where id=v_subscription) then
    raise exception 'QA Daily: 410 antigo revogou renovacao recente.';
  end if;
  if (select status<>'failed' or attempts<>1 or next_attempt_at<>now() from app_private.daily_report_deliveries where id=v_delivery) then
    raise exception 'QA Daily: renovacao em curso nao retomou tentativa limitada de hoje.';
  end if;
  update app_private.daily_report_deliveries set status='processing',attempts=3,locked_at=now() where id=v_delivery;
  perform public.lc_complete_daily_report_delivery_v1(v_delivery,false,true,410,'QA limite apos renovacao');
  if (select status from app_private.daily_report_deliveries where id=v_delivery)<>'dead' then
    raise exception 'QA Daily: heartbeat de renovacao removeu o limite de tentativas.';
  end if;

  if has_table_privilege('anon','app_private.web_push_subscriptions','SELECT')
    or has_table_privilege('authenticated','app_private.daily_report_deliveries','SELECT')
    or has_function_privilege('anon','public.lc_claim_daily_report_deliveries_v1(integer)','EXECUTE')
    or has_function_privilege('authenticated','public.lc_complete_daily_report_delivery_v1(uuid,boolean,boolean,integer,text)','EXECUTE') then
    raise exception 'QA Daily: ACL privada exposta.';
  end if;
  execute 'set local role service_role';
  perform count(*) from public.lc_claim_daily_report_deliveries_v1(50);
  execute 'reset role';
  raise notice 'QA Daily: datas, zero, fila, retries, titularidade, renovacao e ACL aprovados.';
end;
$daily_queue_qa$;
rollback;
