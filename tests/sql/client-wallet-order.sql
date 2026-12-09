-- LOCAL/STAGING isolado: somente fixtures sinteticas, sem dados reais.
-- Sessao gerada em memoria; nenhuma credencial retornada; ROLLBACK final.
begin;
set local statement_timeout = '120s';
select set_config('app.legal_gate_bypass', 'on', true);

do $wallet_order_qa$
declare
  v_admin uuid := gen_random_uuid();
  v_agency_a uuid := gen_random_uuid();
  v_agency_b uuid := gen_random_uuid();
  v_foreign_agency uuid := gen_random_uuid();
  v_client uuid := gen_random_uuid();
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_c uuid := gen_random_uuid();
  v_d uuid := gen_random_uuid();
  v_new uuid := gen_random_uuid();
  v_foreign_store uuid := gen_random_uuid();
  v_admin_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_admin_second_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_a_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_b_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_client_token text := gen_random_uuid()::text || gen_random_uuid()::text;
  v_result jsonb;
  v_all jsonb;
  v_row jsonb;
  v_case record;
  v_error text;
begin
  select id into v_admin from public.app_users where role::text='admin' and is_active limit 1;
  if v_admin is null then
    v_admin := gen_random_uuid();
    insert into public.app_users(id,nick,nick_key,password_hash,full_name,role,is_active)
    values(v_admin,'qa-order-'||v_admin,'qa-order-'||v_admin,'not-used','QA Order Admin','admin',true);
  end if;
  insert into public.app_users(id,nick,nick_key,password_hash,full_name,role,admin_user_id,is_active,store_limit,prospection_store_limit)
  values
    (v_agency_a,'qa-order-'||v_agency_a,'qa-order-'||v_agency_a,'not-used','QA Agency A','technician',v_admin,true,5,5),
    (v_agency_b,'qa-order-'||v_agency_b,'qa-order-'||v_agency_b,'not-used','QA Agency B','technician',v_admin,true,5,5);
  insert into public.stores(id,admin_user_id,name,nick,nick_key,created_at)
  values
    (v_a,v_admin,'QA Shared','qa-order-'||v_a,'qa-order-'||v_a,now()-interval '40 minutes'),
    (v_b,v_admin,'QA A','qa-order-'||v_b,'qa-order-'||v_b,now()-interval '30 minutes'),
    (v_c,v_admin,'QA B','qa-order-'||v_c,'qa-order-'||v_c,now()-interval '20 minutes'),
    (v_d,v_admin,'QA Unassigned','qa-order-'||v_d,'qa-order-'||v_d,now()-interval '10 minutes');
  insert into app_private.store_agency_accesses(store_id,admin_user_id,agency_user_id,is_active,created_by)
  values
    (v_a,v_admin,v_agency_a,true,v_admin),(v_a,v_admin,v_agency_b,true,v_admin),
    (v_b,v_admin,v_agency_a,true,v_admin),(v_c,v_admin,v_agency_b,true,v_admin);
  insert into public.app_users(id,nick,nick_key,password_hash,full_name,role,admin_user_id,store_id,is_active)
  values(v_client,'qa-order-'||v_client,'qa-order-'||v_client,'not-used','QA Client','store',v_admin,v_a,true);
  insert into public.app_sessions(user_id,token_hash,expires_at)
  values
    (v_admin,encode(extensions.digest(v_admin_token::bytea,'sha256'),'hex'),now()+interval '1 hour'),
    (v_admin,encode(extensions.digest(v_admin_second_token::bytea,'sha256'),'hex'),now()+interval '1 hour'),
    (v_agency_a,encode(extensions.digest(v_a_token::bytea,'sha256'),'hex'),now()+interval '1 hour'),
    (v_agency_b,encode(extensions.digest(v_b_token::bytea,'sha256'),'hex'),now()+interval '1 hour'),
    (v_client,encode(extensions.digest(v_client_token::bytea,'sha256'),'hex'),now()+interval '1 hour');

  if public.lc_get_client_wallet_orders_v1(v_admin_token)<>'[]'::jsonb then raise exception 'QA Wallet: usuario novo recebeu preferencias alheias.'; end if;
  v_result := public.lc_save_client_wallet_order_v1(v_admin_token,null,array[v_b,v_a],0);
  if v_result->'ordered_store_ids'<>to_jsonb(array[v_b,v_a,v_d,v_c]) or (v_result->>'revision')::bigint<>1
    or v_result->'agency_id'<>'null'::jsonb then raise exception 'QA Wallet: ordem global/canonica inicial incorreta.'; end if;
  perform public.lc_save_client_wallet_order_v1(v_admin_token,v_agency_a,array[v_a,v_b],0);
  perform public.lc_save_client_wallet_order_v1(v_admin_token,v_agency_b,array[v_c,v_a],0);
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_second_token);
  if jsonb_array_length(v_all)<>3 then raise exception 'QA Wallet: GET nao trouxe todos os contextos do mesmo usuario.'; end if;

  v_result := public.lc_save_client_wallet_order_v1(v_a_token,null,array[v_b,v_a],0);
  if v_result->>'agency_id'<>v_agency_a::text or v_result->'ordered_store_ids'<>to_jsonb(array[v_b,v_a]) then
    raise exception 'QA Wallet: tecnico ampliou NULL para todas as agencias.';
  end if;
  perform public.lc_save_client_wallet_order_v1(v_b_token,v_agency_b,array[v_a,v_c],0);
  v_all := public.lc_get_client_wallet_orders_v1(v_a_token);
  if jsonb_array_length(v_all)<>1 or v_all->0->'ordered_store_ids'<>to_jsonb(array[v_b,v_a]) then
    raise exception 'QA Wallet: preferencias pessoais de admin/tecnicos foram misturadas.';
  end if;
  if public.lc_get_client_wallet_orders_v1(v_client_token)<>'[]'::jsonb then
    raise exception 'QA Wallet: perfil cliente recebeu preferencias.';
  end if;

  -- Cliente criado entre abertura do editor e save entra somente ao final.
  insert into public.stores(id,admin_user_id,name,nick,nick_key)
  values(v_new,v_admin,'QA New','qa-order-'||v_new,'qa-order-'||v_new);
  insert into app_private.store_agency_accesses(store_id,admin_user_id,agency_user_id,is_active,created_by)
  values(v_new,v_admin,v_agency_a,true,v_admin);
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_token);
  select item into v_row from jsonb_array_elements(v_all) item where item->'agency_id'='null'::jsonb;
  if v_row->'ordered_store_ids'<>to_jsonb(array[v_b,v_a,v_d,v_c,v_new]) or (v_row->>'revision')::bigint<>1 then
    raise exception 'QA Wallet: cliente novo alterou posicoes salvas ou versao de leitura.';
  end if;
  v_result := public.lc_save_client_wallet_order_v1(v_admin_token,null,array[v_a,v_b,v_d,v_c],1);
  if v_result->'ordered_store_ids'<>to_jsonb(array[v_a,v_b,v_d,v_c,v_new]) then raise exception 'QA Wallet: save concorrente perdeu cliente novo.'; end if;
  v_result := public.lc_save_client_wallet_order_v1(v_admin_token,null,array[v_c],2);
  if v_result->'ordered_store_ids'<>to_jsonb(array[v_c,v_a,v_b,v_d,v_new]) then raise exception 'QA Wallet: lista parcial apagou ordem anterior.'; end if;

  -- Parametros invalidos e versao de outra aba sao recusados atomicamente.
  for v_case in select * from (values
    ('duplicate',v_admin_token,null::uuid,array[v_a,v_a],3::bigint,'22023'),
    ('null-id',v_admin_token,null::uuid,array[null::uuid],3::bigint,'22023'),
    ('null-array',v_admin_token,null::uuid,null::uuid[],3::bigint,'22023'),
    ('null-revision',v_admin_token,null::uuid,array[v_a],null::bigint,'22023'),
    ('negative-revision',v_admin_token,null::uuid,array[v_a],-1::bigint,'22023'),
    ('stale-device',v_admin_second_token,null::uuid,array[v_a],1::bigint,'40001'),
    ('foreign-store',v_admin_token,null::uuid,array[v_foreign_store],3::bigint,'42501'),
    ('foreign-agency',v_admin_token,v_foreign_agency,array[v_a],0::bigint,'42501'),
    ('other-agency',v_a_token,v_agency_b,array[v_a],0::bigint,'42501'),
    ('outside-access',v_a_token,v_agency_a,array[v_c],1::bigint,'42501'),
    ('client-profile',v_client_token,null::uuid,array[v_a],0::bigint,'42501')
  ) fixture(name,session_token,agency_id,ids,revision,expected_state) loop
    v_error := null;
    begin perform public.lc_save_client_wallet_order_v1(v_case.session_token,v_case.agency_id,v_case.ids,v_case.revision);
    exception when others then get stacked diagnostics v_error = returned_sqlstate;
    end;
    if v_error is distinct from v_case.expected_state then raise exception 'QA Wallet: caso % nao foi rejeitado corretamente (%).',v_case.name,v_error; end if;
  end loop;
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_token);
  select item into v_row from jsonb_array_elements(v_all) item where item->'agency_id'='null'::jsonb;
  if (v_row->>'revision')::bigint<>3 or v_row->'ordered_store_ids'<>v_result->'ordered_store_ids' then
    raise exception 'QA Wallet: falha de validacao alterou preferencia existente.';
  end if;

  -- Toda leitura e save revalidam acesso atual, sem expor IDs historicos.
  update app_private.store_agency_accesses set is_active=false where store_id=v_b and agency_user_id=v_agency_a;
  v_all := public.lc_get_client_wallet_orders_v1(v_a_token);
  if v_all->0->'ordered_store_ids'<>to_jsonb(array[v_a,v_new]) then raise exception 'QA Wallet: leitura vazou acesso removido.'; end if;
  update public.stores set is_active=false where id=v_a;
  v_all := public.lc_get_client_wallet_orders_v1(v_a_token);
  if v_all->0->'ordered_store_ids'<>to_jsonb(array[v_new]) then raise exception 'QA Wallet: leitura incluiu loja inativa.'; end if;
  v_error := null;
  begin perform public.lc_save_client_wallet_order_v1(v_a_token,v_agency_a,array[v_a],1);
  exception when insufficient_privilege then v_error := '42501'; end;
  if v_error is null then raise exception 'QA Wallet: save aceitou loja inativa.'; end if;
  delete from public.stores where id=v_d;
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_token);
  select item into v_row from jsonb_array_elements(v_all) item where item->'agency_id'='null'::jsonb;
  if v_row->'ordered_store_ids'<>to_jsonb(array[v_c,v_b,v_new]) then raise exception 'QA Wallet: leitura incluiu cliente excluido.'; end if;
  update public.app_users set is_active=false where id=v_agency_b;
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_token);
  if jsonb_array_length(v_all)<>2 then raise exception 'QA Wallet: contexto de agencia inativa foi retornado.'; end if;

  -- Wrapper anon com custom session; tabela e helpers internos inacessiveis.
  execute 'set local role anon';
  v_all := public.lc_get_client_wallet_orders_v1(v_admin_token);
  v_result := public.lc_save_client_wallet_order_v1(v_admin_token,null,array[v_new,v_c,v_b],3);
  execute 'reset role';
  if (v_result->>'revision')::bigint<>4 then raise exception 'QA Wallet: wrapper anon valido falhou.'; end if;
  if has_table_privilege('anon','app_private.client_wallet_orders','SELECT')
    or has_table_privilege('authenticated','app_private.client_wallet_orders','UPDATE')
    or has_function_privilege('anon','app_private.client_wallet_ordered_ids(uuid,uuid,uuid[],uuid[])','EXECUTE') then
    raise exception 'QA Wallet: tabela ou helper privado exposto.';
  end if;
  v_error := null;
  begin perform public.lc_get_client_wallet_orders_v1(gen_random_uuid()::text);
  exception when others then get stacked diagnostics v_error=returned_sqlstate; end;
  if v_error is null then raise exception 'QA Wallet: sessao invalida recebeu preferencias.'; end if;
  raise notice 'QA Wallet: usuario, agencia, acessos, canonizacao, versao e ACL aprovados.';
end;
$wallet_order_qa$;
rollback;
