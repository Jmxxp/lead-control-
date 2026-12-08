-- QA transacional do responsavel obrigatorio. Execute em ambiente LOCAL ou
-- STAGING isolado com as migrations atuais. Todas as fixtures sao sinteticas.
-- Para simular legado, apenas a nova trigger e suspensa durante a criacao de
-- duas fixtures, sob lock transacional; nao execute este teste na producao.
-- O ROLLBACK final reverte todas as fixtures e alteracoes.

begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_catalog.set_config('app.legal_gate_bypass', 'on', true);

do $responsible_qa$
declare
  v_suffix text := pg_catalog.replace(extensions.gen_random_uuid()::text, '-', '');
  v_admin uuid;
  v_store uuid := extensions.gen_random_uuid();
  v_other_store uuid := extensions.gen_random_uuid();
  v_staff uuid := extensions.gen_random_uuid();
  v_inactive uuid := extensions.gen_random_uuid();
  v_archived uuid := extensions.gen_random_uuid();
  v_foreign uuid := extensions.gen_random_uuid();
  v_id uuid;
  v_legacy uuid := extensions.gen_random_uuid();
  v_legacy_sale uuid := extensions.gen_random_uuid();
  v_attendance uuid;
  v_updated_at timestamptz;
  v_import_id uuid;
  v_token text := 'qa-required-owner-' || extensions.gen_random_uuid()::text;
  v_today date := pg_catalog.timezone('America/Sao_Paulo', pg_catalog.clock_timestamp())::date;
  v_result jsonb;
  v_before jsonb;
  v_after jsonb;
  v_payload jsonb;
  v_bad_payload jsonb;
  v_expected_error boolean;
  v_count integer;
begin
  select id into v_admin from public.app_users
  where role::text = 'admin' and is_active limit 1;
  if v_admin is null then
    insert into public.app_users(nick, nick_key, password_hash, full_name, role, is_active)
    values ('qa-owner-admin-' || v_suffix, 'qa-owner-admin-' || v_suffix,
      'qa-hash-not-used', 'QA Responsavel Admin', 'admin', true)
    returning id into v_admin;
  end if;

  insert into public.stores(id, admin_user_id, name, nick, nick_key,
    lead_enabled, prospection_enabled, attendance_enabled)
  values
    (v_store, v_admin, 'QA Responsavel', 'qa-owner-a-' || v_suffix, 'qa-owner-a-' || v_suffix, true, true, true),
    (v_other_store, v_admin, 'QA Outra Loja', 'qa-owner-b-' || v_suffix, 'qa-owner-b-' || v_suffix, true, true, true);
  insert into public.app_sessions(user_id, token_hash, expires_at)
  values (v_admin, pg_catalog.encode(extensions.digest(v_token::bytea, 'sha256'), 'hex'), now() + interval '1 hour');
  insert into public.prospection_professionals(id, store_id, admin_user_id, name, is_active, archived_at)
  values
    (v_staff, v_store, v_admin, 'QA Ana Responsavel', true, null),
    (v_inactive, v_store, v_admin, 'QA Pausado', false, null),
    (v_archived, v_store, v_admin, 'QA Arquivado', false, now()),
    (v_foreign, v_other_store, v_admin, 'QA Outra Loja', true, null);

  -- Contrato de RPC: nao aceita omissao, inativo, arquivado ou outra loja.
  v_expected_error := false;
  begin
    perform public.lc_upsert_prospection(v_token, null, v_store, 'QA sem responsavel');
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA responsavel: RPC aceitou NULL.'; end if;
  foreach v_id in array array[v_inactive, v_archived, v_foreign] loop
    v_expected_error := false;
    begin
      perform public.lc_upsert_prospection(v_token, null, v_store, 'QA invalido',
        null, null, null, 'blue', '{}'::text[], v_id);
    exception when check_violation then v_expected_error := true;
    end;
    if not v_expected_error then raise exception 'QA responsavel: RPC aceitou profissional invalido %.', v_id; end if;
  end loop;

  v_id := public.lc_upsert_prospection(v_token, null, v_store, 'QA Responsavel valido',
    '11990007701', null, 'Registro QA', 'blue', '{}'::text[], v_staff);
  if not exists(select 1 from public.prospections where id = v_id
    and professional_id = v_staff and professional_name_snapshot = 'QA Ana Responsavel') then
    raise exception 'QA responsavel: vinculo/snapshot inicial incorreto.';
  end if;
  v_expected_error := false;
  begin
    update public.prospections set professional_id = null, professional_name_snapshot = null where id = v_id;
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA responsavel: DML apagou atribuicao existente.'; end if;

  -- Compra e snapshots ja registrados nao se perdem ao arquivar a pessoa.
  perform public.lc_set_prospection_outcome(v_token, v_id, true, true, 500, 'QA-OWNER-SALE-' || v_suffix);
  select pg_catalog.jsonb_build_object(
    'id', bonus_professional_id_snapshot, 'name', bonus_professional_name_snapshot,
    'minimum', bonus_minimum_snapshot, 'amount', bonus_amount_snapshot,
    'eligible', bonus_eligible_snapshot, 'awarded', bonus_awarded_amount_snapshot,
    'status', bonus_credit_status_snapshot)
  into v_before from public.prospections where id = v_id;
  update public.prospection_professionals set is_active = false, archived_at = now() where id = v_staff;
  perform public.lc_upsert_prospection(v_token, v_id, v_store, 'QA Metadata corrigido',
    '11990007701', null, 'Alteracao legitima', 'blue', '{}'::text[], v_staff);
  update public.prospections set professional_name_snapshot = null where id = v_id;
  select pg_catalog.jsonb_build_object(
    'id', bonus_professional_id_snapshot, 'name', bonus_professional_name_snapshot,
    'minimum', bonus_minimum_snapshot, 'amount', bonus_amount_snapshot,
    'eligible', bonus_eligible_snapshot, 'awarded', bonus_awarded_amount_snapshot,
    'status', bonus_credit_status_snapshot)
  into v_after from public.prospections where id = v_id;
  if v_before is distinct from v_after or not exists(select 1 from public.prospections
    where id = v_id and professional_name_snapshot = 'QA Ana Responsavel'
      and purchase_amount = 500 and professional_id = v_staff) then
    raise exception 'QA responsavel: arquivo/edicao apagou identidade ou bonus.';
  end if;
  v_expected_error := false;
  begin delete from public.prospection_professionals where id = v_staff;
  exception when foreign_key_violation then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA responsavel: hard delete apagou a pessoa referenciada.'; end if;

  -- Seeds legadas: a suspensao e somente deste guard, nunca das FKs/owners.
  alter table public.prospections disable trigger prospections_require_responsible;
  insert into public.prospections(id, admin_user_id, store_id, name, phone,
    professional_id, professional_name_snapshot)
  values (v_legacy, v_admin, v_store, 'QA Legado sem identidade', '11990007702', null, null);
  insert into public.prospections(id, admin_user_id, store_id, name, phone,
    professional_id, professional_name_snapshot, returned_at, purchased_at, purchase_amount, purchase_order)
  values (v_legacy_sale, v_admin, v_store, 'QA Compra historica sem identidade', '11990007703',
    null, null, now() - interval '2 days', now() - interval '1 day', 250, 'QA-LEGACY-' || v_suffix);
  alter table public.prospections enable trigger prospections_require_responsible;

  update public.prospections set notes = 'Correcao de metadados sem inventar responsavel' where id = v_legacy;
  v_expected_error := false;
  begin perform public.lc_set_prospection_outcome(v_token, v_legacy, true, null, null, null);
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA responsavel: legado recebeu novo retorno sem ID.'; end if;
  v_expected_error := false;
  begin perform public.lc_set_prospection_outcome(v_token, v_legacy, true, true, 250, 'QA-BLOCKED-' || v_suffix);
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error then raise exception 'QA responsavel: legado recebeu nova compra sem ID.'; end if;
  perform public.lc_set_prospection_outcome(v_token, v_legacy_sale, null, false, null, null);
  if not exists(select 1 from public.prospections where id = v_legacy_sale
    and professional_id is null and professional_name_snapshot is null and purchased_at is null) then
    raise exception 'QA responsavel: cancelamento de legado foi bloqueado ou inventou pessoa.';
  end if;

  -- Cadastro indireto: o executante do atendimento nao e o prospector.
  update public.prospection_professionals set is_active = true, archived_at = null where id = v_staff;
  select count(*) into v_count from public.attendances where store_id = v_store;
  v_expected_error := false;
  begin
    perform public.lc_upsert_attendance_v4(
      p_session_token => v_token, p_store_id => v_store,
      p_professional_name => 'QA Ana Responsavel', p_customer_name => 'QA Legado sem identidade',
      p_phone => '11990007702', p_cpf => null, p_description => 'Compra indireta bloqueada',
      p_tag => 'purchase', p_service_value => null,
      p_service_orders => pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('service_order', 'QA-INDIRECT-' || v_suffix, 'amount', 250)),
      p_attended_on => v_today, p_idempotency_key => 'qa-indirect-owner-' || v_suffix
    );
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error or (select count(*) from public.attendances where store_id = v_store) <> v_count then
    raise exception 'QA responsavel: compra indireta deixou resultado/atendimento parcial.';
  end if;
  -- Apos selecao explicita, o mesmo atendimento pode ser criado/cancelado.
  perform public.lc_upsert_prospection(v_token, v_legacy, v_store, 'QA Legado corrigido',
    '11990007702', null, 'Responsavel escolhido explicitamente', 'blue', '{}'::text[], v_staff);
  v_result := public.lc_upsert_attendance_v4(
    p_session_token => v_token, p_store_id => v_store,
    p_professional_name => 'QA Ana Responsavel', p_customer_name => 'QA Legado corrigido',
    p_phone => '11990007702', p_cpf => null, p_description => 'Compra indireta valida',
    p_tag => 'purchase', p_service_value => null,
    p_service_orders => pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('service_order', 'QA-INDIRECT-' || v_suffix, 'amount', 250)),
    p_attended_on => v_today, p_idempotency_key => 'qa-indirect-owner-' || v_suffix
  );
  v_attendance := coalesce(v_result #>> '{attendance,id}', v_result #>> '{record,id}')::uuid;
  select updated_at into strict v_updated_at from public.attendances where id = v_attendance;
  perform public.lc_cancel_attendance_v1(v_token, v_attendance, v_store,
    v_updated_at, 'Cancelamento QA responsavel obrigatorio');
  if not exists(select 1 from public.prospections where id = v_legacy
    and purchased_at is null and professional_id = v_staff)
    or not exists(select 1 from public.attendances where id = v_attendance and canceled_at is not null) then
    raise exception 'QA responsavel: cancelamento indireto regrediu a identidade.';
  end if;

  -- Importacao: o guard cobre qualquer writer, inclusive o legado. A previa
  -- antiga valida o formato sem executar INSERT; a confirmacao deve falhar
  -- atomicamente quando faltar responsavel, sem lote/configuracao parcial.
  v_payload := pg_catalog.jsonb_build_object(
    'format', 'prospec-backup', 'schema_version', 1, 'exported_at', now(),
    'integrity', pg_catalog.jsonb_build_object('import_ready', true),
    'data', pg_catalog.jsonb_build_object('stores', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('id', 'qa-source-owner', 'daily_goal', 7,
        'tags', '[]'::jsonb,
        'professionals', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'id', 'qa-external-staff', 'name', 'QA Ana Responsavel', 'is_active', true)),
        'prospects', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'id', 'qa-import-owner', 'store_id', 'qa-source-owner', 'name', 'QA Importacao responsavel',
          'phone', '11990007704', 'probability', 'blue', 'tags', '[]'::jsonb,
          'professional_id', 'qa-external-staff', 'professional_name_snapshot', 'QA Ana Responsavel',
          'created_at', now() - interval '2 days', 'updated_at', now() - interval '1 day'
        ))
      )
    ))
  );
  v_bad_payload := pg_catalog.jsonb_set(v_payload, '{data,stores,0,professionals}', '[]'::jsonb);
  v_bad_payload := pg_catalog.jsonb_set(v_bad_payload, '{data,stores,0,prospects,0,professional_id}', 'null'::jsonb);
  v_bad_payload := pg_catalog.jsonb_set(v_bad_payload, '{data,stores,0,prospects,0,professional_name_snapshot}', 'null'::jsonb);
  select count(*) into v_count from public.prospection_import_batches where store_id = v_store;
  v_expected_error := false;
  begin perform public.lc_import_prospec_backup(v_token, v_store, v_bad_payload, false);
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error
    or (select count(*) from public.prospection_import_batches where store_id = v_store) <> v_count
    or exists(select 1 from public.prospections where store_id = v_store and import_source_id = 'qa-import-owner') then
    raise exception 'QA responsavel: importacao sem identidade criou dados parciais.';
  end if;
  perform public.lc_import_prospec_backup(v_token, v_store, v_payload, false);
  select id into strict v_import_id from public.prospections
  where store_id = v_store and import_source_id = 'qa-import-owner';

  -- Reaplicar identidade EXISTENTE arquivada nao e nova atribuicao. Nao usar
  -- o bloco professionals, pois ele restaura o profissional no importador.
  update public.prospection_professionals set is_active = false, archived_at = now() where id = v_staff;
  v_payload := pg_catalog.jsonb_set(v_payload, '{data,stores,0,professionals}', '[]'::jsonb);
  v_payload := pg_catalog.jsonb_set(v_payload, '{data,stores,0,prospects,0,updated_at}', pg_catalog.to_jsonb(now()));
  perform public.lc_import_prospec_backup(v_token, v_store, v_payload, false);
  if not exists(select 1 from public.prospections where id = v_import_id and professional_id = v_staff)
    or not exists(select 1 from public.prospection_professionals where id = v_staff and archived_at is not null) then
    raise exception 'QA responsavel: replay de historico arquivado perdeu identidade/restaurou a pessoa.';
  end if;

  -- Um backup mais novo e incompleto nao pode apagar o vinculo existente.
  v_bad_payload := pg_catalog.jsonb_set(v_payload, '{data,stores,0,prospects,0,professional_name_snapshot}', 'null'::jsonb);
  v_bad_payload := pg_catalog.jsonb_set(v_bad_payload, '{data,stores,0,prospects,0,professional_id}', 'null'::jsonb);
  v_bad_payload := pg_catalog.jsonb_set(v_bad_payload, '{data,stores,0,prospects,0,updated_at}', pg_catalog.to_jsonb(now() + interval '1 second'));
  v_expected_error := false;
  begin perform public.lc_import_prospec_backup(v_token, v_store, v_bad_payload, false);
  exception when check_violation then v_expected_error := true;
  end;
  if not v_expected_error or not exists(select 1 from public.prospections
    where id = v_import_id and professional_id = v_staff and professional_name_snapshot = 'QA Ana Responsavel') then
    raise exception 'QA responsavel: backup incompleto apagou o responsavel.';
  end if;

  -- A exclusao integral da loja continua autorizada: NO ACTION nao bloqueia
  -- as cascatas, inclusive com registros/atendimentos cancelados neste teste.
  perform public.lc_delete_store_permanently(v_token, v_store);
  if exists(select 1 from public.prospections where store_id = v_store)
    or exists(select 1 from public.prospection_professionals where store_id = v_store)
    or exists(select 1 from public.stores where id = v_store) then
    raise exception 'QA responsavel: exclusao integral da loja deixou filhos.';
  end if;
  raise notice 'QA responsavel: RPC, DML, arquivo, legado, importacao, bonus, atendimento/cancelamento e cascade aprovados.';
end;
$responsible_qa$;

rollback;
