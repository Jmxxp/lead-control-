-- A remoção da equipe preserva o cadastro e os registros históricos da loja.
-- Requer a migration preserve_archived_staff_in_attendance_history.
begin;

set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_catalog.set_config('app.legal_gate_bypass', 'on', true);

do $test$
declare
  v_suffix text := replace(extensions.gen_random_uuid()::text, '-', '');
  v_token text := 'qa-archived-staff-' || v_suffix;
  v_admin_id uuid;
  v_store_id uuid;
  v_archived_id uuid;
  v_current_id uuid;
  v_prospection_id uuid;
  v_attendance_id uuid;
  v_attendance_before jsonb;
  v_prospection_before jsonb;
  v_workspace jsonb;
  v_archive_identity jsonb;
  v_page jsonb;
  v_analysis jsonb;
begin
  select id into v_admin_id from public.app_users where role = 'admin';
  if v_admin_id is null then
    insert into public.app_users (nick, nick_key, password_hash, full_name, role)
    values ('qa-' || v_suffix, 'qa-' || v_suffix, 'qa-unused', 'Admin QA', 'admin')
    returning id into v_admin_id;
  else
    update public.app_users
    set is_active = true, login_blocked = false
    where id = v_admin_id and (not is_active or login_blocked);
  end if;

  insert into public.app_sessions (user_id, token_hash, expires_at)
  values (v_admin_id, encode(extensions.digest(v_token::bytea, 'sha256'), 'hex'), now() + interval '1 hour');

  insert into public.stores (admin_user_id, name, nick, nick_key, attendance_enabled, prospection_enabled)
  values (v_admin_id, 'Loja QA histórico', 'qa-' || v_suffix, 'qa-' || v_suffix, true, true)
  returning id into v_store_id;

  v_archived_id := public.lc_upsert_store_team_member(v_token, v_store_id, null, 'Profissional arquivado', true);
  v_current_id := public.lc_upsert_store_team_member(v_token, v_store_id, null, 'Profissional atual', true);

  insert into public.prospections (
    admin_user_id, store_id, name, phone, professional_id, professional_name_snapshot
  ) values (
    v_admin_id, v_store_id, 'Cliente histórico QA', '11900000000', v_archived_id, 'Nome anterior'
  ) returning id into v_prospection_id;

  insert into public.attendances (
    admin_user_id, store_id, professional_id, professional_name_snapshot,
    prospection_id, customer_name, phone, phone_normalized, description, tag, service_value, match_status,
    attended_at, idempotency_key, request_fingerprint, metadata
  ) values (
    v_admin_id, v_store_id, v_archived_id, 'Nome anterior', v_prospection_id,
    'Cliente histórico QA', '11900000000', app_private.attendance_normalize_phone('11900000000'),
    'Descrição do histórico', 'budget', 50, 'prospection',
    now() - interval '6 months', v_suffix, repeat('a', 64), '{"source":"qa"}'::jsonb
  ) returning id into v_attendance_id;

  -- O registro arquivado fica fora dos 100 retornados no workspace sem filtros.
  insert into public.attendances (
    admin_user_id, store_id, professional_id, professional_name_snapshot,
    customer_name, phone, phone_normalized, description, tag, attended_at,
    idempotency_key, request_fingerprint
  )
  select v_admin_id, v_store_id, v_current_id, 'Profissional atual',
    'Cliente recente QA', '11900000001', app_private.attendance_normalize_phone('11900000001'),
    'Atendimento recente', 'other',
    now() - interval '1 day', v_suffix || '-' || n, repeat('b', 64)
  from generate_series(1, 100) n;

  select to_jsonb(a) into v_attendance_before from public.attendances a where a.id = v_attendance_id;
  select to_jsonb(p) into v_prospection_before from public.prospections p where p.id = v_prospection_id;
  perform public.lc_archive_store_team_member(v_token, v_store_id, v_archived_id);

  if exists (select 1 from public.lc_list_store_team(v_token, v_store_id) where id = v_archived_id)
     or not exists (
       select 1 from public.prospection_professionals
       where id = v_archived_id and not is_active and archived_at is not null
         and archived_by = v_admin_id
     ) then
    raise exception 'A remoção deve arquivar o cadastro e retirá-lo da equipe ativa.';
  end if;

  if v_attendance_before is distinct from (select to_jsonb(a) from public.attendances a where a.id = v_attendance_id)
     or v_prospection_before is distinct from (select to_jsonb(p) from public.prospections p where p.id = v_prospection_id) then
    raise exception 'A remoção alterou um registro histórico da pessoa.';
  end if;

  v_workspace := public.lc_get_attendance_workspace(v_token, v_store_id);
  v_archive_identity := jsonb_build_array(jsonb_build_object('id', v_archived_id, 'name', 'Profissional arquivado'));
  if v_workspace -> 'professionals' @> v_archive_identity
     or not coalesce(v_workspace -> 'historical_professionals' @> v_archive_identity, false)
     or v_workspace -> 'attendances' @> jsonb_build_array(jsonb_build_object('id', v_attendance_id)) then
    raise exception 'O workspace deve informar separadamente o cadastro arquivado, mesmo fora da página recente.';
  end if;

  v_page := public.lc_list_attendances_v4(v_token, v_store_id, p_professional_id => v_archived_id);
  v_analysis := public.lc_get_attendance_analysis_v1(v_token, v_store_id, p_professional_id => v_archived_id);
  if (v_page ->> 'total')::integer is distinct from 1
     or not (v_page -> 'items' @> jsonb_build_array(jsonb_build_object('id', v_attendance_id)))
     or (v_analysis #>> '{metrics,total}')::integer is distinct from 1
     or (v_analysis #>> '{metrics,service_value}')::numeric is distinct from 50 then
    raise exception 'O filtro deve manter histórico e valores mesmo com um snapshot de nome anterior.';
  end if;
end;
$test$;

rollback;
