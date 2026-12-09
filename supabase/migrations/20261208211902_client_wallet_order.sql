-- Ordem pessoal dos clientes, independente por usuario e contexto de agencia.
-- A lista comercial e seus acessos continuam sendo a autoridade dos IDs.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

create table app_private.client_wallet_orders (
  user_id uuid not null references public.app_users(id) on delete cascade,
  admin_user_id uuid not null references public.app_users(id) on delete cascade,
  agency_id uuid references public.app_users(id) on delete cascade,
  context_key text generated always as (coalesce(agency_id::text, 'all')) stored,
  ordered_store_ids uuid[] not null default '{}'::uuid[],
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, context_key),
  constraint client_wallet_orders_one_dimension check (array_ndims(ordered_store_ids) <= 1),
  constraint client_wallet_orders_no_null_ids check (array_position(ordered_store_ids, null) is null)
);
alter table app_private.client_wallet_orders enable row level security;
revoke all on table app_private.client_wallet_orders from public, anon, authenticated, service_role;
create index client_wallet_orders_admin_idx on app_private.client_wallet_orders(admin_user_id);
create index client_wallet_orders_agency_idx on app_private.client_wallet_orders(agency_id) where agency_id is not null;

create function app_private.client_wallet_scope(
  p_admin_user_id uuid, p_user_id uuid, p_user_role public.app_user_role, p_agency_id uuid
)
returns uuid
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_agency_id uuid;
begin
  if p_user_role::text = 'technician' then
    if p_agency_id is not null and p_agency_id <> p_user_id then
      raise exception 'A agencia pode organizar somente a propria carteira.' using errcode = '42501';
    end if;
    v_agency_id := p_user_id;
  elsif p_user_role::text = 'admin' then
    v_agency_id := p_agency_id;
  else
    raise exception 'Este perfil nao pode organizar a carteira de clientes.' using errcode = '42501';
  end if;
  if v_agency_id is not null and not exists (
    select 1 from public.app_users agency
    where agency.id = v_agency_id and agency.admin_user_id = p_admin_user_id
      and agency.role::text = 'technician' and agency.is_active
  ) then
    raise exception 'Agencia nao encontrada ou sem acesso ativo.' using errcode = '42501';
  end if;
  return v_agency_id;
end;
$$;

create function app_private.client_wallet_ordered_ids(
  p_admin_user_id uuid, p_agency_id uuid,
  p_requested_ids uuid[] default '{}'::uuid[], p_previous_ids uuid[] default '{}'::uuid[]
)
returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$
  with authorized as (
    select store_record.id, store_record.created_at
    from public.stores store_record
    where store_record.admin_user_id = p_admin_user_id and store_record.is_active
      and (p_agency_id is null or exists (
        select 1 from app_private.store_agency_accesses access
        where access.store_id = store_record.id and access.admin_user_id = p_admin_user_id
          and access.agency_user_id = p_agency_id and access.is_active
      ))
  ), candidates as (
    select requested.id, 0 as priority, requested.position
    from unnest(coalesce(p_requested_ids, '{}'::uuid[])) with ordinality requested(id, position)
    join authorized on authorized.id = requested.id
    union all
    select previous.id, 1, previous.position
    from unnest(coalesce(p_previous_ids, '{}'::uuid[])) with ordinality previous(id, position)
    join authorized on authorized.id = previous.id
    union all
    select authorized.id, 2, row_number() over(order by authorized.created_at desc, authorized.id)
    from authorized
  ), unique_candidates as (
    select distinct on (candidates.id) candidates.id, candidates.priority, candidates.position
    from candidates order by candidates.id, candidates.priority, candidates.position
  )
  select coalesce(array_agg(unique_candidates.id order by unique_candidates.priority, unique_candidates.position, unique_candidates.id), '{}'::uuid[])
  from unique_candidates;
$$;

create function app_private.rpc_get_client_wallet_orders_v1(p_session_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_session record;
begin
  select * into v_session from app_private.session_user(p_session_token);
  if v_session.user_role::text not in ('admin', 'technician') then return '[]'::jsonb; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'agency_id', preference.agency_id,
      'ordered_store_ids', app_private.client_wallet_ordered_ids(
        v_session.admin_user_id, preference.agency_id, preference.ordered_store_ids
      ),
      'revision', preference.revision
    ) order by preference.context_key), '[]'::jsonb)
    from app_private.client_wallet_orders preference
    where preference.user_id = v_session.user_id
      and preference.admin_user_id = v_session.admin_user_id
      and (v_session.user_role::text = 'admin' or preference.agency_id = v_session.user_id)
      and (preference.agency_id is null or exists (
        select 1 from public.app_users agency
        where agency.id = preference.agency_id and agency.admin_user_id = v_session.admin_user_id
          and agency.role::text = 'technician' and agency.is_active
      ))
  );
end;
$$;

create function app_private.rpc_save_client_wallet_order_v1(
  p_session_token text, p_agency_id uuid, p_ordered_store_ids uuid[],
  p_expected_revision bigint default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_session record;
  v_agency_id uuid;
  v_context_key text;
  v_previous_ids uuid[];
  v_allowed_ids uuid[];
  v_ordered_ids uuid[];
  v_revision bigint := 0;
begin
  select * into v_session from app_private.session_user(p_session_token);
  v_agency_id := app_private.client_wallet_scope(
    v_session.admin_user_id, v_session.user_id, v_session.user_role, p_agency_id
  );
  v_context_key := coalesce(v_agency_id::text, 'all');
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'A versao da lista e obrigatoria. Reabra Organizar para continuar.' using errcode = '22023';
  end if;
  if p_ordered_store_ids is null or array_ndims(p_ordered_store_ids) > 1
    or array_position(p_ordered_store_ids, null) is not null
    or cardinality(p_ordered_store_ids) <> (select count(distinct requested.id) from unnest(p_ordered_store_ids) requested(id)) then
    raise exception 'Informe uma ordem valida, sem clientes repetidos ou vazios.' using errcode = '22023';
  end if;

  -- Serializa inclusive o primeiro save, quando ainda nao existe uma linha.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'client-wallet-order:' || v_session.user_id::text || ':' || v_context_key, 0
  ));
  select preference.ordered_store_ids, preference.revision
  into v_previous_ids, v_revision
  from app_private.client_wallet_orders preference
  where preference.user_id = v_session.user_id and preference.context_key = v_context_key
  for update;
  v_revision := coalesce(v_revision, 0);
  if p_expected_revision <> v_revision then
    raise exception 'A ordem mudou em outra aba ou aparelho. Reabra Organizar para revisar a lista.' using errcode = '40001';
  end if;
  v_allowed_ids := app_private.client_wallet_ordered_ids(v_session.admin_user_id, v_agency_id);
  if exists (
    select 1 from unnest(p_ordered_store_ids) requested(id)
    where not (requested.id = any(v_allowed_ids))
  ) then
    raise exception 'Ha clientes indisponiveis neste contexto. Atualize a lista e tente novamente.' using errcode = '42501';
  end if;
  -- Lista parcial preserva os restantes ja ordenados e anexa clientes novos.
  v_ordered_ids := app_private.client_wallet_ordered_ids(
    v_session.admin_user_id, v_agency_id, p_ordered_store_ids, v_previous_ids
  );
  insert into app_private.client_wallet_orders(user_id, admin_user_id, agency_id, ordered_store_ids, revision, updated_at)
  values(v_session.user_id, v_session.admin_user_id, v_agency_id, v_ordered_ids, v_revision + 1, now())
  on conflict (user_id, context_key) do update
  set ordered_store_ids = excluded.ordered_store_ids,
      revision = excluded.revision,
      updated_at = excluded.updated_at;
  return jsonb_build_object('agency_id', v_agency_id, 'ordered_store_ids', v_ordered_ids, 'revision', v_revision + 1);
end;
$$;

create function public.lc_get_client_wallet_orders_v1(p_session_token text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select app_private.rpc_get_client_wallet_orders_v1(p_session_token); $$;

create function public.lc_save_client_wallet_order_v1(
  p_session_token text, p_agency_id uuid, p_ordered_store_ids uuid[],
  p_expected_revision bigint default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select app_private.rpc_save_client_wallet_order_v1(p_session_token, p_agency_id, p_ordered_store_ids, p_expected_revision); $$;

revoke all on function app_private.client_wallet_scope(uuid, uuid, public.app_user_role, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.client_wallet_ordered_ids(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function app_private.rpc_get_client_wallet_orders_v1(text) from public, anon, authenticated, service_role;
revoke all on function app_private.rpc_save_client_wallet_order_v1(text, uuid, uuid[], bigint) from public, anon, authenticated, service_role;
revoke all on function public.lc_get_client_wallet_orders_v1(text) from public, anon, authenticated, service_role;
revoke all on function public.lc_save_client_wallet_order_v1(text, uuid, uuid[], bigint) from public, anon, authenticated, service_role;
grant execute on function app_private.rpc_get_client_wallet_orders_v1(text) to anon, authenticated;
grant execute on function app_private.rpc_save_client_wallet_order_v1(text, uuid, uuid[], bigint) to anon, authenticated;
grant execute on function public.lc_get_client_wallet_orders_v1(text) to anon, authenticated;
grant execute on function public.lc_save_client_wallet_order_v1(text, uuid, uuid[], bigint) to anon, authenticated;

comment on table app_private.client_wallet_orders is 'Ordem pessoal por usuario e agencia; IDs sempre revalidados pela sessao e pelos acessos comerciais.';
notify pgrst, 'reload schema';
commit;
