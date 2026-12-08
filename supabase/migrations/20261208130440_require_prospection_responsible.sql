-- Responsavel obrigatorio em novas prospeccoes e reatribuicoes;
-- preservacao explicita da identidade e dos resultados legados.
-- Nenhum backfill: o responsavel de uma prospeccao nao pode ser inferido pelo
-- profissional que posteriormente executou um atendimento/venda.

begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

create or replace function app_private.enforce_prospection_responsible()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_previous public.prospections%rowtype;
  v_has_previous boolean := false;
  v_same_assignment boolean := false;
  v_professional_name text;
begin
  if tg_op = 'UPDATE' then
    v_previous := old;
    v_has_previous := true;
  else
    -- BEFORE INSERT tambem executa no INSERT ... ON CONFLICT do importador.
    -- Reconhecer a linha realmente existente permite reaplicar um backup sem
    -- rejeitar seu responsavel historico agora arquivado. Isso nao autoriza
    -- criar uma nova linha com profissional arquivado, nem mudar atribuicao.
    select prospection.* into v_previous
    from public.prospections prospection
    where prospection.id = new.id
      and prospection.store_id = new.store_id
      and prospection.admin_user_id = new.admin_user_id
    for update;
    v_has_previous := found;

    if not v_has_previous and new.import_source_id is not null then
      select prospection.* into v_previous
      from public.prospections prospection
      where prospection.store_id = new.store_id
        and prospection.admin_user_id = new.admin_user_id
        and prospection.import_source = new.import_source
        and prospection.import_source_store_id = new.import_source_store_id
        and prospection.import_source_id = new.import_source_id
      for update;
      v_has_previous := found;
    end if;
  end if;

  v_same_assignment := v_has_previous
    and new.professional_id is not distinct from v_previous.professional_id
    and new.store_id = v_previous.store_id
    and new.admin_user_id = v_previous.admin_user_id;

  if not v_same_assignment then
    if new.professional_id is null then
      raise exception using
        errcode = '23514',
        message = 'Selecione um responsavel ativo desta loja para a prospeccao.';
    end if;

    select professional.name into v_professional_name
    from public.prospection_professionals professional
    where professional.id = new.professional_id
      and professional.store_id = new.store_id
      and professional.admin_user_id = new.admin_user_id
      and professional.is_active
      and professional.archived_at is null
    for share;
    if not found then
      raise exception using
        errcode = '23514',
        message = 'O responsavel deve estar ativo e pertencer a esta loja.';
    end if;
    new.professional_name_snapshot := v_professional_name;
  elsif new.professional_id is not null then
    -- Sem reatribuicao, o arquivamento nao invalida uma prospeccao existente.
    -- O nome historico nao e apagado por um formulario/importacao parcial.
    select professional.name into v_professional_name
    from public.prospection_professionals professional
    where professional.id = new.professional_id
      and professional.store_id = new.store_id
      and professional.admin_user_id = new.admin_user_id
    for share;
    if not found then
      raise exception using
        errcode = '23514',
        message = 'O responsavel historico nao pertence a esta loja.';
    end if;
    new.professional_name_snapshot := coalesce(
      nullif(pg_catalog.btrim(v_previous.professional_name_snapshot), ''),
      v_professional_name
    );
  else
    -- Legado sem ID pode receber correcoes e cancelamentos; nao recebe uma
    -- identidade ficticia nem novos resultados antes de uma selecao valida.
    new.professional_name_snapshot := v_previous.professional_name_snapshot;
  end if;

  if v_has_previous and new.professional_id is null and (
    (v_previous.returned_at is null and new.returned_at is not null)
    or (v_previous.purchased_at is null and new.purchased_at is not null)
  ) then
    raise exception using
      errcode = '23514',
      message = 'Defina o responsavel da prospeccao antes de registrar retorno ou compra.';
  end if;

  -- Os snapshots bonus_* e os vinculos/owners de Atendimento permanecem sob
  -- responsabilidade dos motores financeiros ja existentes.
  return new;
end;
$$;

drop trigger if exists prospections_require_responsible on public.prospections;
create trigger prospections_require_responsible
before insert or update on public.prospections
for each row execute function app_private.enforce_prospection_responsible();

revoke all on function app_private.enforce_prospection_responsible()
  from public, anon, authenticated;

-- A FK anterior usava SET NULL: excluir uma pessoa apagava a atribuicao.
-- NO ACTION impede o hard delete referenciado. Diferentemente de RESTRICT,
-- o check no fim da instrucao permite as cascatas completas de loja/admin.
do $replace_professional_fk$
declare
  v_constraint record;
  v_found boolean := false;
begin
  for v_constraint in
    select constraints.conname
    from pg_catalog.pg_constraint constraints
    join pg_catalog.pg_attribute attributes
      on attributes.attrelid = constraints.conrelid
      and attributes.attnum = constraints.conkey[1]
    where constraints.conrelid = 'public.prospections'::regclass
      and constraints.confrelid = 'public.prospection_professionals'::regclass
      and constraints.contype = 'f'
      and pg_catalog.array_length(constraints.conkey, 1) = 1
      and attributes.attname = 'professional_id'
  loop
    v_found := true;
    execute pg_catalog.format(
      'alter table public.prospections drop constraint %I',
      v_constraint.conname
    );
  end loop;
  if not v_found then
    raise exception 'FK de responsavel de prospeccao nao encontrada; revise o schema antes de aplicar.';
  end if;
  alter table public.prospections
    add constraint prospections_responsible_identity_fkey
    foreign key (professional_id)
    references public.prospection_professionals(id)
    on delete no action
    deferrable initially immediate;
end;
$replace_professional_fk$;

-- Corpo baseado na definicao REAL obtida do banco. Mantem assinatura, acesso,
-- escopo, etiquetas e normalizacao; valida o responsavel antes da escrita e
-- admite manter uma atribuicao historica cujo profissional foi arquivado.
create or replace function app_private.rpc_upsert_prospection(
  p_session_token text,
  p_prospection_id uuid,
  p_store_id uuid,
  p_name text,
  p_phone text default null,
  p_cpf text default null,
  p_notes text default null,
  p_probability text default 'blue',
  p_tags text[] default '{}'::text[],
  p_professional_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session record;
  v_store_id uuid;
  v_prospection_id uuid;
  v_existing public.prospections%rowtype;
  v_professional_name text;
  v_tags text[];
begin
  select * into v_session from app_private.session_user(p_session_token);
  v_store_id := case when v_session.user_role::text = 'store' then v_session.user_store_id else p_store_id end;

  if not app_private.prospection_store_allowed(
    v_session.admin_user_id, v_session.user_id, v_session.user_role,
    v_session.user_store_id, v_store_id, false
  ) then
    raise exception 'Cliente nao encontrado ou sem permissao.';
  end if;
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_name, ''))) = 0 then
    raise exception 'Informe o nome da prospeccao.';
  end if;
  if coalesce(p_probability, '') not in ('red', 'yellow', 'blue', 'green') then
    raise exception 'Probabilidade invalida.';
  end if;

  if p_prospection_id is not null then
    select prospection.* into v_existing
    from public.prospections prospection
    where prospection.id = p_prospection_id
      and prospection.admin_user_id = v_session.admin_user_id
      and prospection.store_id = v_store_id
    for update;
    if not found then
      raise exception 'Prospeccao nao encontrada ou sem permissao.';
    end if;
  end if;

  if p_professional_id is null then
    if p_prospection_id is null or v_existing.professional_id is not null then
      raise exception using
        errcode = '23514',
        message = 'Selecione um responsavel ativo desta loja para a prospeccao.';
    end if;
    v_professional_name := v_existing.professional_name_snapshot;
  else
    select professional.name into v_professional_name
    from public.prospection_professionals professional
    where professional.id = p_professional_id
      and professional.store_id = v_store_id
      and professional.admin_user_id = v_session.admin_user_id
      and (
        (professional.is_active and professional.archived_at is null)
        or (p_prospection_id is not null and v_existing.professional_id = p_professional_id)
      )
    for share;
    if not found then
      raise exception using
        errcode = '23514',
        message = 'O responsavel deve estar ativo e pertencer a esta loja.';
    end if;
  end if;

  select coalesce(pg_catalog.array_agg(tag.label order by tag.label), '{}'::text[])
  into v_tags
  from public.prospection_tags tag
  where tag.store_id = v_store_id
    and tag.admin_user_id = v_session.admin_user_id
    and tag.label = any(coalesce(p_tags, '{}'::text[]));

  if p_prospection_id is null then
    insert into public.prospections (
      admin_user_id, store_id, name, phone, cpf, notes, probability, tags,
      professional_id, professional_name_snapshot, created_by, updated_by
    ) values (
      v_session.admin_user_id, v_store_id, pg_catalog.btrim(p_name),
      nullif(pg_catalog.btrim(coalesce(p_phone, '')), ''),
      nullif(pg_catalog.btrim(coalesce(p_cpf, '')), ''),
      nullif(pg_catalog.btrim(coalesce(p_notes, '')), ''),
      p_probability, v_tags, p_professional_id, v_professional_name,
      v_session.user_id, v_session.user_id
    ) returning id into v_prospection_id;
  else
    update public.prospections prospection
    set name = pg_catalog.btrim(p_name),
        phone = nullif(pg_catalog.btrim(coalesce(p_phone, '')), ''),
        cpf = nullif(pg_catalog.btrim(coalesce(p_cpf, '')), ''),
        notes = nullif(pg_catalog.btrim(coalesce(p_notes, '')), ''),
        probability = p_probability,
        tags = v_tags,
        professional_id = p_professional_id,
        professional_name_snapshot = v_professional_name,
        updated_by = v_session.user_id
    where prospection.id = p_prospection_id
      and prospection.admin_user_id = v_session.admin_user_id
      and prospection.store_id = v_store_id
    returning prospection.id into v_prospection_id;
  end if;
  return v_prospection_id;
end;
$$;

comment on function app_private.enforce_prospection_responsible() is
  'Exige responsavel ativo e da mesma loja em novos registros/reatribuicoes, conserva a identidade historica e bloqueia novos resultados do legado sem ID.';
comment on constraint prospections_responsible_identity_fkey on public.prospections is
  'Profissionais referenciados devem ser arquivados; a exclusao completa da loja/admin continua em cascata.';

notify pgrst, 'reload schema';
commit;
