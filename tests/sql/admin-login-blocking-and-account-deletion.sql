-- Fixtures sinteticas: bloqueio de agencia/loja e exclusao com historico cancelado.
-- Requer 20261030124727_admin_login_blocking_and_account_deletion.sql.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_catalog.set_config('app.legal_gate_bypass', 'on', true);

do $account_test$
declare
  v_suffix text := replace(extensions.gen_random_uuid()::text, '-', '');
  v_password text := 'qa-login-password';
  v_admin uuid;
  v_agency uuid;
  v_store_a uuid;
  v_store_b uuid;
  v_user_a uuid;
  v_user_b uuid;
  v_attendance_a uuid;
  v_attendance_b uuid;
  v_professional uuid;
  v_terms uuid;
  v_acceptance uuid;
  v_admin_token text;
  v_agency_token text;
  v_store_token text;
  v_extra_token text;
  v_result jsonb;
  v_before jsonb;
  v_audit jsonb;
  v_error text;
  v_expected timestamptz;
begin
  select id into v_admin from public.app_users where role::text = 'admin' order by created_at, id limit 1;
  if v_admin is null then
    insert into public.app_users (nick, nick_key, password_hash, full_name, role)
    values ('qa-login-admin-' || v_suffix, 'qa-login-admin-' || v_suffix,
      'unused-qa-hash', 'Admin QA Login', 'admin') returning id into v_admin;
  end if;
  v_admin_token := 'qa-login-admin-token-' || v_suffix;
  insert into public.app_sessions (user_id, token_hash, expires_at)
  values (v_admin, encode(extensions.digest(v_admin_token, 'sha256'), 'hex'), now() + interval '1 hour');
  v_result := public.lc_create_technician_with_feature_plan(v_admin_token,
    'Agencia QA Login', 'qa-login-agency-' || v_suffix, v_password, 3, 3);
  v_agency := (v_result->>'id')::uuid;
  insert into public.stores (admin_user_id, technician_user_id, name, nick, nick_key, attendance_enabled)
  values (v_admin, v_agency, 'Loja QA Login A', 'qa-login-a-' || v_suffix, 'qa-login-a-' || v_suffix, true)
  returning id into v_store_a;
  insert into public.stores (admin_user_id, technician_user_id, name, nick, nick_key, attendance_enabled)
  values (v_admin, v_agency, 'Loja QA Login B', 'qa-login-b-' || v_suffix, 'qa-login-b-' || v_suffix, true)
  returning id into v_store_b;
  insert into public.app_users (admin_user_id, store_id, nick, nick_key, password_hash, full_name, role)
  values (v_admin, v_store_a, 'qa-login-a-' || v_suffix, 'qa-login-a-' || v_suffix,
    extensions.crypt(v_password, extensions.gen_salt('bf')), 'Loja QA Login A', 'store') returning id into v_user_a;
  insert into public.app_users (admin_user_id, store_id, nick, nick_key, password_hash, full_name, role)
  values (v_admin, v_store_b, 'qa-login-b-' || v_suffix, 'qa-login-b-' || v_suffix,
    extensions.crypt(v_password, extensions.gen_salt('bf')), 'Loja QA Login B', 'store') returning id into v_user_b;
  perform public.lc_set_store_agency_accesses(v_admin_token, v_store_a, array[v_agency]);
  perform public.lc_set_store_agency_accesses(v_admin_token, v_store_b, array[v_agency]);
  select session_token into v_agency_token from public.lc_login('qa-login-agency-' || v_suffix, v_password);
  select session_token into v_extra_token from public.lc_login('qa-login-agency-' || v_suffix, v_password);
  select session_token into v_store_token from public.lc_login('qa-login-a-' || v_suffix, v_password);

  -- Somente Admin pode consultar e alterar o bloqueio, inclusive se souber IDs.
  begin
    perform public.lc_set_account_login_blocked(v_agency_token, 'store', v_store_a, true);
  exception when insufficient_privilege then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Agencia conseguiu bloquear outro login.'; end if;
  v_error := null;
  begin
    perform public.lc_list_account_login_statuses(v_store_token);
  exception when insufficient_privilege then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Loja conseguiu consultar bloqueios.'; end if;
  v_error := null;
  begin
    perform public.lc_set_account_login_blocked(v_admin_token, 'technician', v_admin, true);
  exception when no_data_found then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'RPC permitiu bloquear o Admin.'; end if;

  -- Bloquear agencia revoga TODAS as sessoes e mantem licencas/carteira/lojas.
  perform public.lc_set_account_login_blocked(v_admin_token, 'technician', v_agency, true);
  if not exists (select 1 from public.lc_list_account_login_statuses(v_admin_token)
      where account_type = 'technician' and account_id = v_agency and login_blocked)
     or exists (select 1 from public.app_sessions where user_id = v_agency and revoked_at is null)
     or not exists (select 1 from public.app_users where id = v_agency and is_active and store_limit = 3)
     or (select count(*) from app_private.store_agency_accesses where agency_user_id = v_agency and is_active) <> 2 then
    raise exception 'Bloqueio da agencia nao preservou cadastro/carteira ou deixou sessoes ativas.';
  end if;
  v_error := null;
  begin
    perform public.lc_login('qa-login-agency-' || v_suffix, v_password);
  exception when invalid_authorization_specification then v_error := sqlerrm;
  end;
  if v_error not like 'Login bloqueado%' or v_error is null then raise exception 'Login bloqueado entrou: %', v_error; end if;
  -- Mesmo uma sessao sintetica ainda nao revogada e rejeitada pelo validador.
  v_extra_token := 'qa-blocked-token-' || v_suffix;
  insert into public.app_sessions (user_id, token_hash, expires_at)
  values (v_agency, encode(extensions.digest(v_extra_token, 'sha256'), 'hex'), now() + interval '1 hour');
  v_error := null;
  begin
    perform public.lc_current_profile(v_extra_token);
  exception when invalid_authorization_specification then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Sessao sintetica burlou bloqueio.'; end if;
  -- A repeticao e idempotente e revoga tambem essa sessao sintetica.
  perform public.lc_set_account_login_blocked(v_admin_token, 'technician', v_agency, true);
  perform public.lc_set_account_login_blocked(v_admin_token, 'technician', v_agency, false);
  v_error := null;
  begin
    perform public.lc_current_profile(v_agency_token);
  exception when invalid_authorization_specification then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Desbloqueio ressuscitou sessao revogada.'; end if;
  select session_token into v_agency_token from public.lc_login('qa-login-agency-' || v_suffix, v_password);

  -- O bloqueio individual da loja nao bloqueia a agencia ou outra loja.
  perform public.lc_set_account_login_blocked(v_admin_token, 'store', v_store_a, true);
  v_error := null;
  begin
    perform public.lc_login('qa-login-a-' || v_suffix, v_password);
  exception when invalid_authorization_specification then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Loja bloqueada conseguiu entrar.'; end if;
  perform public.lc_current_profile(v_agency_token);
  perform public.lc_login('qa-login-b-' || v_suffix, v_password);
  if not exists (select 1 from public.lc_list_stores(v_admin_token) where id = v_store_a) then
    raise exception 'Loja bloqueada sumiu do gerenciamento.';
  end if;
  perform public.lc_set_account_login_blocked(v_admin_token, 'store', v_store_a, false);
  select session_token into v_store_token from public.lc_login('qa-login-a-' || v_suffix, v_password);

  insert into public.prospection_professionals (admin_user_id, store_id, name)
  values (v_admin, v_store_a, 'Atendente QA Login') returning id into v_professional;
  insert into public.prospection_professionals (admin_user_id, store_id, name)
  values (v_admin, v_store_b, 'Atendente QA Login');
  v_result := public.lc_upsert_attendance_v4(v_store_token, v_store_a, 'Atendente QA Login',
    'Cliente QA A', '11990000001', null, 'Atendimento QA', 'other', 10, '[]'::jsonb,
    timezone('America/Sao_Paulo', now())::date, 'qa-login-attendance-a-' || v_suffix);
  v_attendance_a := (v_result#>>'{attendance,id}')::uuid;
  select updated_at into v_expected from public.attendances where id = v_attendance_a;
  perform public.lc_cancel_attendance_v1(v_store_token, v_attendance_a, v_store_a, v_expected, 'Cancelamento QA A');
  v_result := public.lc_upsert_attendance_v4(v_agency_token, v_store_b, 'Atendente QA Login',
    'Cliente QA B', '11990000002', null, 'Atendimento QA', 'other', 20, '[]'::jsonb,
    timezone('America/Sao_Paulo', now())::date, 'qa-login-attendance-b-' || v_suffix);
  v_attendance_b := (v_result#>>'{attendance,id}')::uuid;
  update public.attendances set updated_by = v_agency where id = v_attendance_b;
  select updated_at into v_expected from public.attendances where id = v_attendance_b;
  perform public.lc_cancel_attendance_v1(v_agency_token, v_attendance_b, v_store_b, v_expected, 'Cancelamento QA B');
  -- RPC de cancelamento usa uma flag local; zera-a para testar a protecao normal.
  perform set_config('app_private.attendance_cancel_write', '', true);
  select to_jsonb(a) into v_before from public.attendances a where id = v_attendance_b;
  select to_jsonb(a) into v_audit from app_private.attendance_cancellation_audit a where attendance_id = v_attendance_b;

  -- Metadados nao podem ser editados manualmente em atendimento cancelado.
  v_error := null;
  begin
    update public.attendances set created_by = null where id = v_attendance_b;
  exception when others then v_error := sqlerrm;
  end;
  if v_error is null then raise exception 'Metadado cancelado foi alterado fora da cascata.'; end if;

  -- Preserva a evidencia juridica ao excluir o login.
  select id into v_terms from public.system_legal_terms order by created_at limit 1;
  insert into public.legal_term_acceptances (
    terms_id, terms_version, terms_title, terms_snapshot, terms_hash, admin_user_id,
    accepting_user_id, account_role, account_name_snapshot, signer_name, signer_role,
    signer_cpf_hash, signer_cpf_last4, signature_data_url, signature_hash, evidence_hash
  ) values (v_terms, 'qa', 'Termo QA', 'Snapshot QA', 'qa', v_admin, v_agency,
    'technician', 'Agencia QA Login', 'Pessoa QA', 'Representante', 'qa', '0000',
    'data:image/png;base64,QA', 'qa', 'qa') returning id into v_acceptance;

  perform public.lc_set_store_agency_accesses(v_admin_token, v_store_a, array[]::uuid[]);
  perform public.lc_set_store_agency_accesses(v_admin_token, v_store_b, array[]::uuid[]);
  perform public.lc_delete_agency_account(v_admin_token, v_agency);
  if exists (select 1 from public.app_users where id = v_agency)
     or exists (select 1 from public.app_sessions where user_id = v_agency)
     or not exists (select 1 from public.legal_term_acceptances where id = v_acceptance and accepting_user_id is null)
     or not exists (select 1 from public.attendances a where a.id = v_attendance_b
       and a.created_by is null and a.updated_by is null
       and (to_jsonb(a) - array['created_by','updated_by','updated_at'])
         = (v_before - array['created_by','updated_by','updated_at']))
     or (select to_jsonb(a) from app_private.attendance_cancellation_audit a where attendance_id = v_attendance_b) is distinct from v_audit then
    raise exception 'Exclusao da agencia falhou ou alterou historico/evidencia.';
  end if;
  perform public.lc_delete_store_permanently(v_admin_token, v_store_a);
  if exists (select 1 from public.stores where id = v_store_a)
     or exists (select 1 from public.app_users where id = v_user_a)
     or exists (select 1 from public.attendances where store_id = v_store_a)
     or not exists (select 1 from app_private.attendance_cancellation_audit where attendance_id = v_attendance_a)
     or not exists (select 1 from public.attendances where id = v_attendance_b) then
    raise exception 'Exclusao da loja falhou, removeu auditoria ou afetou outra loja.';
  end if;
  raise notice 'QA login: bloqueio/desbloqueio, sessoes, permissoes, exclusao de agencia/loja e preservacao de auditoria passaram.';
end;
$account_test$;
rollback;
