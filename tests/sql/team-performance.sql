-- QA transacional da visao geral de funcionarios/financeiro de Atendimentos.
-- Execute em local/staging com as migrations atuais; somente fixtures
-- sinteticas e ROLLBACK final. Nao depende de nomes ou IDs de clientes reais.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_catalog.set_config('app.legal_gate_bypass', 'on', true);

do $team_performance_qa$
declare
  v_suffix text := pg_catalog.replace(extensions.gen_random_uuid()::text, '-', '');
  v_admin uuid;
  v_agency uuid := extensions.gen_random_uuid();
  v_client uuid := extensions.gen_random_uuid();
  v_store_a uuid := extensions.gen_random_uuid();
  v_store_b uuid := extensions.gen_random_uuid();
  v_locked_store uuid := extensions.gen_random_uuid();
  v_staff_a uuid := extensions.gen_random_uuid();
  v_staff_b uuid := extensions.gen_random_uuid();
  v_staff_zero uuid := extensions.gen_random_uuid();
  v_archived uuid := extensions.gen_random_uuid();
  v_paused uuid := extensions.gen_random_uuid();
  v_admin_token text := 'qa-team-admin-' || extensions.gen_random_uuid()::text;
  v_agency_token text := 'qa-team-agency-' || extensions.gen_random_uuid()::text;
  v_client_token text := 'qa-team-client-' || extensions.gen_random_uuid()::text;
  v_today date := pg_catalog.timezone('America/Sao_Paulo', pg_catalog.now())::date;
  v_day date;
  v_fixture record;
  v_index integer := 0;
  v_created jsonb;
  v_result jsonb;
  v_row jsonb;
  v_id uuid;
  v_updated_at timestamptz;
  v_expected_error boolean;
begin
  v_day := v_today - 7;
  select id into v_admin from public.app_users where role::text = 'admin' and is_active limit 1;
  if v_admin is null then
    insert into public.app_users(nick, nick_key, password_hash, full_name, role, is_active)
    values ('qa-team-admin-' || v_suffix, 'qa-team-admin-' || v_suffix,
      'qa-hash-not-used', 'QA Team Admin', 'admin', true) returning id into v_admin;
  end if;
  insert into public.app_users(id, nick, nick_key, password_hash, full_name, role,
    admin_user_id, store_limit, prospection_store_limit, is_active)
  values(v_agency, 'qa-team-agency-' || v_suffix, 'qa-team-agency-' || v_suffix,
    'qa-hash-not-used', 'QA Team Agency', 'technician', v_admin, 3, 3, true);
  insert into public.stores(id, admin_user_id, name, nick, nick_key, attendance_enabled)
  values
    (v_store_a, v_admin, 'QA Team A', 'qa-team-a-' || v_suffix, 'qa-team-a-' || v_suffix, true),
    (v_store_b, v_admin, 'QA Team B', 'qa-team-b-' || v_suffix, 'qa-team-b-' || v_suffix, true),
    (v_locked_store, v_admin, 'QA Team Sem Acesso', 'qa-team-no-' || v_suffix, 'qa-team-no-' || v_suffix, false);
  insert into app_private.store_agency_accesses(store_id, admin_user_id, agency_user_id, is_active, created_by)
  values(v_store_a, v_admin, v_agency, true, v_admin);
  insert into public.app_users(id, nick, nick_key, password_hash, full_name, role,
    admin_user_id, store_id, is_active)
  values(v_client, 'qa-team-client-' || v_suffix, 'qa-team-client-' || v_suffix,
    'qa-hash-not-used', 'QA Team Client', 'store', v_admin, v_store_a, true);
  insert into public.app_sessions(user_id, token_hash, expires_at)
  values
    (v_admin, pg_catalog.encode(extensions.digest(v_admin_token::bytea, 'sha256'), 'hex'), now() + interval '1 hour'),
    (v_agency, pg_catalog.encode(extensions.digest(v_agency_token::bytea, 'sha256'), 'hex'), now() + interval '1 hour'),
    (v_client, pg_catalog.encode(extensions.digest(v_client_token::bytea, 'sha256'), 'hex'), now() + interval '1 hour');
  insert into public.prospection_professionals(id, store_id, admin_user_id, name, is_active)
  values
    (v_staff_a, v_store_a, v_admin, 'QA Ana Homonima', true),
    (v_staff_b, v_store_b, v_admin, 'QA Ana Homonima', true),
    (v_staff_zero, v_store_a, v_admin, 'QA Sem Movimento', true),
    (v_archived, v_store_a, v_admin, 'QA Historico Arquivado', true),
    (v_paused, v_store_a, v_admin, 'QA Inativo Sem Movimento', false);

  for v_fixture in select * from(values
    ('a-sale', v_store_a, 'QA Ana Homonima', 'purchase', 111.25::numeric, 25.50::numeric),
    ('a-budget', v_store_a, 'QA Ana Homonima', 'budget', null::numeric, 14.50::numeric),
    ('a-other', v_store_a, 'QA Ana Homonima', 'other', null::numeric, null::numeric),
    ('a-archive', v_store_a, 'QA Historico Arquivado', 'purchase', 88.75::numeric, 10.00::numeric),
    ('b-sale', v_store_b, 'QA Ana Homonima', 'purchase', 300.00::numeric, 30.00::numeric),
    ('a-cancel', v_store_a, 'QA Ana Homonima', 'purchase', 999.00::numeric, 999.00::numeric),
    ('a-before', v_store_a, 'QA Ana Homonima', 'purchase', 25.00::numeric, null::numeric),
    ('b-after', v_store_b, 'QA Ana Homonima', 'purchase', 35.00::numeric, null::numeric),
    ('a-retention', v_store_a, 'QA Ana Homonima', 'purchase', 45.00::numeric, null::numeric)
  ) fixture(key, store_id, staff_name, tag, purchase_value, service_value) loop
    v_index := v_index + 1;
    v_created := public.lc_upsert_attendance_v4(
      p_session_token => v_admin_token, p_store_id => v_fixture.store_id,
      p_professional_name => v_fixture.staff_name, p_customer_name => 'QA Team ' || v_fixture.key,
      p_phone => '1199300' || pg_catalog.lpad(v_index::text, 4, '0'), p_cpf => null,
      p_description => 'Cenario financeiro QA por loja e funcionario', p_tag => v_fixture.tag,
      p_service_value => v_fixture.service_value,
      p_service_orders => case when v_fixture.tag = 'purchase' then pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('service_order', 'TEAM-' || v_suffix || '-' || v_fixture.key, 'amount', v_fixture.purchase_value)
      ) else '[]'::jsonb end,
      p_attended_on => v_day, p_idempotency_key => 'team-' || v_suffix || '-' || v_fixture.key
    );
    v_id := coalesce(v_created #>> '{attendance,id}', v_created #>> '{record,id}')::uuid;
    if v_fixture.key = 'a-cancel' then
      select updated_at into strict v_updated_at from public.attendances where id = v_id;
      perform public.lc_cancel_attendance_v1(v_admin_token, v_id, v_fixture.store_id, v_updated_at, 'QA Team cancelamento');
    elsif v_fixture.key = 'a-before' then
      update public.attendances set attended_at = (v_day::timestamp at time zone 'America/Sao_Paulo') - interval '1 microsecond' where id = v_id;
    elsif v_fixture.key = 'b-after' then
      update public.attendances set attended_at = (v_day + 1)::timestamp at time zone 'America/Sao_Paulo' where id = v_id;
    elsif v_fixture.key = 'a-retention' then
      update public.attendances set attended_at = now() - interval '3 years' where id = v_id;
    elsif v_fixture.key = 'a-sale' then
      update public.attendances set attended_at = v_day::timestamp at time zone 'America/Sao_Paulo' where id = v_id;
    end if;
  end loop;
  update public.prospection_professionals set is_active = false, archived_at = now() where id = v_archived;

  v_result := public.lc_get_team_performance_v1(v_admin_token, v_day, v_day, array[v_store_a, v_store_b]);
  if pg_catalog.jsonb_array_length(v_result->'stores') <> 2
    or pg_catalog.jsonb_array_length(v_result->'professionals') <> 4
    or (v_result #>> '{metrics,total}')::integer <> 5
    or (v_result #>> '{metrics,purchases}')::integer <> 3
    or (v_result #>> '{metrics,revenue}')::numeric <> 500
    or (v_result #>> '{metrics,service_value}')::numeric <> 80
    or (v_result #>> '{metrics,average_service_value}')::numeric <> 16
    or (v_result #>> '{metrics,ticket}')::numeric <> 166.67 then
    raise exception 'QA Team: consolidado/fuso/cancelamento incorreto: %', v_result;
  end if;
  select item into strict v_row from pg_catalog.jsonb_array_elements(v_result->'professionals') item
  where item->>'professional_id' = v_staff_a::text and item->>'store_id' = v_store_a::text;
  if (v_row->>'total')::integer <> 3 or (v_row->>'conversion')::numeric <> 33.3
    or (v_row->>'service_value')::numeric <> 40 or (v_row->>'average_service_value')::numeric <> 13.33 then
    raise exception 'QA Team: homonimos/financeiro individual incorreto: %', v_row;
  end if;
  if (select count(*) from pg_catalog.jsonb_array_elements(v_result->'professionals') item
    where item->>'name' = 'QA Ana Homonima') <> 2
    or not exists(select 1 from pg_catalog.jsonb_array_elements(v_result->'professionals') item
      where item->>'professional_id' = v_staff_zero::text and (item->>'total')::integer = 0)
    or not exists(select 1 from pg_catalog.jsonb_array_elements(v_result->'professionals') item
      where item->>'professional_id' = v_archived::text and (item->>'total')::integer = 1) then
    raise exception 'QA Team: ativos sem venda, arquivados ou identidades entre lojas incorretos.';
  end if;

  -- Agencia e cliente nao podem ampliar a carteira por parametros manuais.
  v_result := public.lc_get_team_performance_v1(v_agency_token, v_day, v_day, null);
  if pg_catalog.jsonb_array_length(v_result->'stores') <> 1
    or (v_result #>> '{stores,0,id}') <> v_store_a::text
    or (v_result #>> '{metrics,revenue}')::numeric <> 200 then
    raise exception 'QA Team: agencia recebeu outra carteira.';
  end if;
  v_result := public.lc_get_team_performance_v1(v_client_token, v_day, v_day, null);
  if pg_catalog.jsonb_array_length(v_result->'stores') <> 1
    or (v_result #>> '{stores,0,id}') <> v_store_a::text then
    raise exception 'QA Team: cliente recebeu outra loja.';
  end if;
  v_expected_error := false;
  begin perform public.lc_get_team_performance_v1(v_agency_token, v_day, v_day, array[v_store_a, v_store_b]);
  exception when insufficient_privilege then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA Team: parametro ampliou a agencia.'; end if;
  foreach v_id in array array[v_locked_store, extensions.gen_random_uuid()] loop
    v_expected_error := false;
    begin perform public.lc_get_team_performance_v1(v_admin_token, v_day, v_day, array[v_id]);
    exception when insufficient_privilege then v_expected_error := true;
    end;
    if not v_expected_error then raise exception 'QA Team: loja bloqueada/inexistente foi aceita.'; end if;
  end loop;
  v_expected_error := false;
  begin perform public.lc_get_team_performance_v1(v_admin_token, v_day, v_day, array[null::uuid]);
  exception when insufficient_privilege then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA Team: ID NULL na lista foi aceito.'; end if;

  v_result := public.lc_get_team_performance_v1(v_admin_token, v_day, v_day, '{}'::uuid[]);
  if (v_result #>> '{metrics,total}')::integer <> 0 or pg_catalog.jsonb_array_length(v_result->'professionals') <> 0 then
    raise exception 'QA Team: recorte vazio trouxe dados.';
  end if;
  v_result := public.lc_get_team_performance_v1(v_admin_token, v_today - 1100, v_today, array[v_store_a]);
  if (v_result #>> '{metrics,revenue}')::numeric <> 225 then
    raise exception 'QA Team: janela de dois anos foi desrespeitada.';
  end if;
  v_result := public.lc_get_team_performance_v1(v_admin_token, null, null, array[v_store_a]);
  if (v_result->>'start_date')::date <> pg_catalog.date_trunc('month', v_today)::date
    or (v_result->>'end_date')::date <> v_today then
    raise exception 'QA Team: fallback nao corresponde ao mes atual em Sao Paulo.';
  end if;
  v_expected_error := false;
  begin perform public.lc_get_team_performance_v1(v_admin_token, v_today, v_day, array[v_store_a]);
  exception when invalid_parameter_value then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA Team: intervalo invertido aceito.'; end if;

  -- Data API usa role anon e sessao customizada: sem sessao valida nao ha dados.
  execute 'set local role anon';
  v_result := public.lc_get_team_performance_v1(v_client_token, v_day, v_day, null);
  execute 'reset role';
  if (v_result #>> '{metrics,revenue}')::numeric <> 200 then
    raise exception 'QA Team: wrapper anon com sessao valida falhou.';
  end if;
  v_expected_error := false;
  begin perform public.lc_get_team_performance_v1('invalid-qa-team-session', v_day, v_day, null);
  exception when others then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA Team: sessao invalida recebeu dados.'; end if;
  raise notice 'QA Team: financeiro, identidade, escopo, datas, cancelamento, retencao e ACL aprovados.';
end;
$team_performance_qa$;
rollback;
