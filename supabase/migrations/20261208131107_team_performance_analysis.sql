-- Visao consolidada, somente leitura de dados comerciais, com a mesma sessao,
-- autorizacao e janela operacional de Atendimentos.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

create or replace function app_private.rpc_get_team_performance_v1(
  p_session_token text,
  p_start_date date,
  p_end_date date,
  p_store_ids uuid[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_session record;
  v_today date := pg_catalog.timezone('America/Sao_Paulo', pg_catalog.now())::date;
  v_start_date date;
  v_end_date date;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_allowed_ids uuid[] := '{}'::uuid[];
  v_store_ids uuid[] := '{}'::uuid[];
  v_result jsonb;
begin
  -- VOLATILE e intencional: session_user pode renovar last_seen da sessao.
  -- Nenhuma venda, profissional, meta ou vinculo e alterado por esta RPC.
  select * into v_session from app_private.session_user(p_session_token);
  v_start_date := coalesce(p_start_date, pg_catalog.date_trunc('month', v_today)::date);
  v_end_date := coalesce(p_end_date, v_today);
  if v_start_date > v_end_date then
    raise exception using errcode = '22023',
      message = 'A data inicial nao pode ser posterior a data final.';
  end if;
  v_start_at := greatest(
    v_start_date::timestamp at time zone 'America/Sao_Paulo',
    pg_catalog.now() - interval '2 years'
  );
  v_end_at := (v_end_date + 1)::timestamp at time zone 'America/Sao_Paulo';

  select coalesce(pg_catalog.array_agg(store.id order by store.id), '{}'::uuid[])
  into v_allowed_ids
  from public.stores store
  where store.admin_user_id = v_session.admin_user_id
    and store.is_active
    and store.attendance_enabled
    and app_private.attendance_store_allowed(
      v_session.admin_user_id, v_session.user_id, v_session.user_role,
      v_session.user_store_id, store.id
    );

  if p_store_ids is null then
    v_store_ids := v_allowed_ids;
  else
    if exists(
      select 1 from pg_catalog.unnest(p_store_ids) requested(id)
      where requested.id is null or not (requested.id = any(v_allowed_ids))
    ) then
      raise exception using errcode = '42501',
        message = 'Uma das lojas solicitadas nao tem Atendimentos ativo ou esta fora do seu acesso.';
    end if;
    select coalesce(pg_catalog.array_agg(distinct requested.id order by requested.id), '{}'::uuid[])
    into v_store_ids from pg_catalog.unnest(p_store_ids) requested(id);
  end if;

  with filtered as materialized (
    select
      attendance.store_id,
      attendance.professional_id,
      coalesce(nullif(pg_catalog.btrim(attendance.professional_name_snapshot), ''), 'Profissional sem cadastro') as snapshot_name,
      attendance.tag,
      coalesce(attendance.purchase_value, 0)::numeric as purchase_value,
      coalesce(attendance.service_value, 0)::numeric as service_value
    from public.attendances attendance
    where attendance.admin_user_id = v_session.admin_user_id
      and attendance.store_id = any(v_store_ids)
      and attendance.canceled_at is null
      and attendance.attended_at >= v_start_at
      and attendance.attended_at < v_end_at
  ), movement as (
    select
      filtered.store_id,
      filtered.professional_id,
      -- IDs iguais nunca sao mesclados entre lojas. Para legado sem ID nao
      -- se atribui um cadastro pelo nome: o nome historico permanece explicito.
      case when filtered.professional_id is null then filtered.snapshot_name else null end as legacy_name,
      pg_catalog.max(filtered.snapshot_name) as snapshot_name,
      pg_catalog.count(*)::bigint as total,
      pg_catalog.count(*) filter(where tag = 'purchase')::bigint as purchases,
      pg_catalog.count(*) filter(where tag = 'budget')::bigint as budgets,
      pg_catalog.count(*) filter(where tag = 'other')::bigint as other,
      coalesce(pg_catalog.sum(purchase_value) filter(where tag = 'purchase'), 0)::numeric as revenue,
      coalesce(pg_catalog.sum(service_value), 0)::numeric as service_value
    from filtered
    group by filtered.store_id, filtered.professional_id,
      case when filtered.professional_id is null then filtered.snapshot_name else null end
  ), active_staff as (
    select professional.id, professional.store_id, professional.name
    from public.prospection_professionals professional
    where professional.admin_user_id = v_session.admin_user_id
      and professional.store_id = any(v_store_ids)
      and professional.is_active
      and professional.archived_at is null
  ), rows as (
    select
      staff.store_id, staff.id as professional_id, staff.name,
      coalesce(movement.total, 0)::bigint as total,
      coalesce(movement.purchases, 0)::bigint as purchases,
      coalesce(movement.budgets, 0)::bigint as budgets,
      coalesce(movement.other, 0)::bigint as other,
      coalesce(movement.revenue, 0)::numeric as revenue,
      coalesce(movement.service_value, 0)::numeric as service_value
    from active_staff staff
    left join movement on movement.store_id = staff.store_id and movement.professional_id = staff.id
    union all
    select
      movement.store_id, movement.professional_id,
      coalesce(professional.name, movement.snapshot_name) as name,
      movement.total, movement.purchases, movement.budgets, movement.other,
      movement.revenue, movement.service_value
    from movement
    left join public.prospection_professionals professional
      on professional.id = movement.professional_id
      and professional.store_id = movement.store_id
      and professional.admin_user_id = v_session.admin_user_id
    where not exists(select 1 from active_staff staff
      where staff.store_id = movement.store_id and staff.id = movement.professional_id)
  ), overall as (
    select
      pg_catalog.count(*)::bigint as total,
      pg_catalog.count(*) filter(where tag = 'purchase')::bigint as purchases,
      coalesce(pg_catalog.sum(purchase_value) filter(where tag = 'purchase'), 0)::numeric as revenue,
      coalesce(pg_catalog.sum(service_value), 0)::numeric as service_value
    from filtered
  )
  select pg_catalog.jsonb_build_object(
    'start_date', v_start_date, 'end_date', v_end_date,
    'stores', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', store.id, 'name', store.name)
        order by store.name, store.id)
      from public.stores store
      where store.id = any(v_store_ids) and store.admin_user_id = v_session.admin_user_id
    ), '[]'::jsonb),
    'professionals', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'store_id', rows.store_id, 'store_name', store.name,
        'professional_id', rows.professional_id, 'name', rows.name,
        'total', rows.total, 'purchases', rows.purchases,
        'budgets', rows.budgets, 'other', rows.other,
        'revenue', rows.revenue, 'service_value', rows.service_value,
        'average_service_value', case when rows.total > 0 then pg_catalog.round(rows.service_value / rows.total, 2) else 0 end,
        'ticket', case when rows.purchases > 0 then pg_catalog.round(rows.revenue / rows.purchases, 2) else 0 end,
        'conversion', case when rows.total > 0 then pg_catalog.round(rows.purchases * 100.0 / rows.total, 1) else 0 end
      ) order by rows.revenue desc, rows.total desc, store.name, rows.name, rows.professional_id)
      from rows join public.stores store on store.id = rows.store_id
        and store.admin_user_id = v_session.admin_user_id
    ), '[]'::jsonb),
    'metrics', pg_catalog.jsonb_build_object(
      'total', overall.total, 'purchases', overall.purchases,
      'revenue', overall.revenue, 'service_value', overall.service_value,
      'average_service_value', case when overall.total > 0 then pg_catalog.round(overall.service_value / overall.total, 2) else 0 end,
      'ticket', case when overall.purchases > 0 then pg_catalog.round(overall.revenue / overall.purchases, 2) else 0 end
    )
  ) into v_result from overall;
  return v_result;
end;
$$;

create or replace function public.lc_get_team_performance_v1(
  p_session_token text,
  p_start_date date,
  p_end_date date,
  p_store_ids uuid[] default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select app_private.rpc_get_team_performance_v1(p_session_token, p_start_date, p_end_date, p_store_ids);
$$;

revoke all on function app_private.rpc_get_team_performance_v1(text, date, date, uuid[])
  from public, anon, authenticated;
revoke all on function public.lc_get_team_performance_v1(text, date, date, uuid[])
  from public, anon, authenticated;
grant execute on function app_private.rpc_get_team_performance_v1(text, date, date, uuid[])
  to anon, authenticated;
grant execute on function public.lc_get_team_performance_v1(text, date, date, uuid[])
  to anon, authenticated;

comment on function public.lc_get_team_performance_v1(text, date, date, uuid[]) is
  'Desempenho e financeiro de funcionarios por loja/ID autorizado; inclui ativos sem movimento e arquivados com historico, exclui cancelados e limita vendas a dois anos.';
notify pgrst, 'reload schema';
commit;
