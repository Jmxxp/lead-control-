-- Expõe profissionais arquivados para consultar o histórico da loja.
begin;

CREATE OR REPLACE FUNCTION app_private.rpc_get_attendance_workspace(p_session_token text, p_store_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app_private', 'public', 'extensions'
AS $function$
declare
  v_session record;
  v_store_id uuid;
  v_store jsonb;
  v_settings jsonb;
  v_professionals jsonb;
  v_historical_professionals jsonb;
  v_recent jsonb;
  v_metrics jsonb;
begin
  select * into v_session from app_private.session_user(p_session_token);

  if v_session.user_role::text = 'store' then
    if p_store_id is not null and p_store_id <> v_session.user_store_id then
      raise exception 'Cliente não pode consultar atendimentos de outra loja.';
    end if;
    v_store_id := v_session.user_store_id;
  else
    v_store_id := p_store_id;
  end if;

  if v_store_id is null then
    raise exception 'Selecione um cliente para consultar os atendimentos.';
  end if;
  if not app_private.attendance_store_allowed(
    v_session.admin_user_id, v_session.user_id, v_session.user_role,
    v_session.user_store_id, v_store_id
  ) then
    raise exception 'Cliente não encontrado ou sem permissão.';
  end if;

  select jsonb_build_object(
    'id', st.id,
    'name', st.name,
    'nick', st.nick,
    'avatar_url', st.avatar_url,
    'technician_user_id', st.technician_user_id,
    'is_active', st.is_active
  ), jsonb_build_object(
    'bonus_minimum', coalesce(ps.bonus_minimum, 300),
    'bonus_amount', coalesce(ps.bonus_amount, 20),
    'accent_color', coalesce(ps.accent_color, '#16855f'),
    'retention_years', 2
  )
  into v_store, v_settings
  from public.stores st
  left join public.prospection_store_settings ps
    on ps.store_id = st.id and ps.admin_user_id = st.admin_user_id
  where st.id = v_store_id
    and st.admin_user_id = v_session.admin_user_id;

  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', pp.id,
      'name', pp.name,
      'is_active', pp.is_active
    ) order by pp.name) filter (where pp.archived_at is null), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', pp.id,
      'name', pp.name
    ) order by pp.name) filter (where pp.archived_at is not null), '[]'::jsonb)
  into v_professionals, v_historical_professionals
  from public.prospection_professionals pp
  where pp.store_id = v_store_id
    and pp.admin_user_id = v_session.admin_user_id;

  v_metrics := app_private.attendance_metrics_json(v_session.admin_user_id, v_store_id);
  v_recent := app_private.rpc_list_attendances_v4(
    p_session_token, v_store_id, null, null, null, null, null, null, null, 100, 0
  );

  return jsonb_build_object(
    'store', v_store,
    'settings', v_settings,
    'permissions', jsonb_build_object(
      'role', v_session.user_role::text,
      'can_view', true,
      'can_create', true,
      'can_manage', v_session.user_role::text in ('admin', 'technician')
    ),
    'tags', jsonb_build_array(
      jsonb_build_object('value', 'budget', 'label', 'Orçamento'),
      jsonb_build_object('value', 'purchase', 'label', 'Compra'),
      jsonb_build_object('value', 'other', 'label', 'Outro')
    ),
    'professionals', v_professionals,
    'historical_professionals', v_historical_professionals,
    'metrics', v_metrics,
    'summary', coalesce(v_metrics -> 'all', '{}'::jsonb),
    'attendances', coalesce(v_recent -> 'items', '[]'::jsonb),
    'records', coalesce(v_recent -> 'items', '[]'::jsonb),
    'recent_attendances', coalesce(v_recent -> 'items', '[]'::jsonb),
    'total', coalesce((v_recent ->> 'total')::bigint, 0),
    'pagination', jsonb_build_object(
      'limit', coalesce((v_recent ->> 'limit')::integer, 100),
      'offset', coalesce((v_recent ->> 'offset')::integer, 0),
      'has_more', coalesce((v_recent ->> 'has_more')::boolean, false)
    ),
    'retention', jsonb_build_object(
      'years', 2,
      'cutoff', now() - interval '2 years',
      'policy', 'rolling'
    )
  );
end;
$function$;

commit;
