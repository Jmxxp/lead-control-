-- Bom Dia Vendedor: redistribute the opening monthly balance over open days.
-- Weekly planning follows the same daily opening balance instead of freezing
-- a quota that could leave the daily target below the month's remaining need.
-- Daily targets use each seller's monthly deficit at the start of the day.
-- All financial ties use stable IDs; the response keeps the original queue order.

begin;
set local lock_timeout = '10s';
set local statement_timeout = '5min';

create or replace function app_private.rebalance_good_morning_daily_goals(
  p_workspace jsonb
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_workspace jsonb := coalesce(p_workspace, '{}'::jsonb);
  v_today date;
  v_month_start date;
  v_month_end date;
  v_week_start date;
  v_week_end date;
  v_closed_days date[] := array[]::date[];
  v_configured boolean := false;
  v_today_is_closed boolean := false;
  v_today_is_working_day boolean := false;
  v_workdays_in_month integer := 0;
  v_workdays_in_week integer := 0;
  v_workdays_from_week_start integer := 0;
  v_remaining_workdays_in_week integer := 0;
  v_remaining_workdays_in_month integer := 0;
  v_week_allocation_workdays integer := 0;
  v_month_allocation_workdays_from_week_start integer := 0;
  v_team_month_goal_cents bigint := 0;
  v_team_month_actual_cents bigint := 0;
  v_team_week_actual_cents bigint := 0;
  v_team_today_actual_cents bigint := 0;
  v_team_week_actual_before_today_cents bigint := 0;
  v_team_month_opening_balance_cents bigint := 0;
  v_team_week_goal_cents bigint := 0;
  v_team_day_goal_cents bigint := 0;
  v_unallocated_month_balance_cents bigint := 0;
  v_allocation_indexes integer[] := array[]::integer[];
  v_enabled boolean[] := array[]::boolean[];
  v_month_goal_cents bigint[] := array[]::bigint[];
  v_month_actual_before_week_cents bigint[] := array[]::bigint[];
  v_week_actual_before_today_cents bigint[] := array[]::bigint[];
  v_month_gap_cents bigint[] := array[]::bigint[];
  v_week_weights bigint[] := array[]::bigint[];
  v_week_goal_cents bigint[] := array[]::bigint[];
  v_day_month_gap_cents bigint[] := array[]::bigint[];
  v_day_weights bigint[] := array[]::bigint[];
  v_day_goal_cents bigint[] := array[]::bigint[];
  v_total_month_gap_cents bigint := 0;
  v_total_enabled_month_goal_cents bigint := 0;
  v_total_day_month_gap_cents bigint := 0;
  v_enabled_count integer := 0;
  v_professionals jsonb := '[]'::jsonb;
  v_goals jsonb := '{}'::jsonb;
  v_today_goal jsonb := '{}'::jsonb;
  v_week_goal jsonb := '{}'::jsonb;
begin
  if pg_catalog.jsonb_typeof(v_workspace) is distinct from 'object'
     or nullif(v_workspace->>'today', '') is null then
    return v_workspace;
  end if;

  v_today := (v_workspace->>'today')::date;
  v_configured := coalesce(
    nullif(v_workspace->>'configured', '')::boolean,
    true
  );
  v_month_start := pg_catalog.date_trunc('month', v_today)::date;
  v_month_end := (v_month_start + interval '1 month - 1 day')::date;
  v_week_start := coalesce(
    nullif(v_workspace->>'week_start', '')::date,
    greatest(
      v_month_start,
      v_today - (extract(isodow from v_today)::integer - 1)
    )
  );
  v_week_end := coalesce(
    nullif(v_workspace->>'week_end', '')::date,
    least(v_month_end, v_today + (7 - extract(isodow from v_today)::integer))
  );
  v_week_start := greatest(v_month_start, v_week_start);
  v_week_end := least(v_month_end, v_week_end);

  select coalesce(
    pg_catalog.array_agg((entries.value->>'date')::date order by entries.ordinality),
    array[]::date[]
  )
  into v_closed_days
  from pg_catalog.jsonb_array_elements(
    case
      when pg_catalog.jsonb_typeof(v_workspace->'closed_days') = 'array'
        then v_workspace->'closed_days'
      else '[]'::jsonb
    end
  ) with ordinality as entries(value, ordinality)
  where pg_catalog.jsonb_typeof(entries.value) = 'object'
    and (entries.value->>'date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

  v_today_is_closed := v_today = any(v_closed_days);
  v_today_is_working_day :=
    extract(isodow from v_today)::integer between 1 and 6
    and not v_today_is_closed;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where calendar.day_value between v_week_start and v_week_end
    )::integer,
    pg_catalog.count(*) filter (
      where calendar.day_value between v_week_start and v_month_end
    )::integer,
    pg_catalog.count(*) filter (
      where calendar.day_value between v_today and v_week_end
    )::integer,
    pg_catalog.count(*) filter (
      where calendar.day_value between v_today and v_month_end
    )::integer
  into
    v_workdays_in_month,
    v_workdays_in_week,
    v_workdays_from_week_start,
    v_remaining_workdays_in_week,
    v_remaining_workdays_in_month
  from (
    select generated.day_value::date
    from pg_catalog.generate_series(
      v_month_start,
      v_month_end,
      interval '1 day'
    ) as generated(day_value)
    where extract(isodow from generated.day_value)::integer between 1 and 6
      and not (generated.day_value::date = any(v_closed_days))
  ) as calendar;

  -- Legacy calendar reference counters remain available to earlier API
  -- consumers. V3 targets below use only the remaining open days, not these
  -- nominal week weights.
  with nominal_calendar as (
    select
      generated.day_value::date as day_value,
      generated.day_value::date
        - (extract(isodow from generated.day_value)::integer - 1) as week_start,
      not (generated.day_value::date = any(v_closed_days)) as is_open
    from pg_catalog.generate_series(
      v_month_start,
      v_month_end,
      interval '1 day'
    ) as generated(day_value)
    where extract(isodow from generated.day_value)::integer between 1 and 6
  ), nominal_weeks as (
    select
      nominal_calendar.week_start,
      case
        when pg_catalog.count(*) filter (where nominal_calendar.is_open) > 0
          then pg_catalog.count(*)::integer
        else 0
      end as allocation_workdays
    from nominal_calendar
    group by nominal_calendar.week_start
  )
  select
    coalesce(pg_catalog.max(nominal_weeks.allocation_workdays) filter (
      where nominal_weeks.week_start =
        v_today - (extract(isodow from v_today)::integer - 1)
    ), 0)::integer,
    coalesce(pg_catalog.sum(nominal_weeks.allocation_workdays) filter (
      where nominal_weeks.week_start >=
        v_today - (extract(isodow from v_today)::integer - 1)
    ), 0)::integer
  into
    v_week_allocation_workdays,
    v_month_allocation_workdays_from_week_start
  from nominal_weeks;

  v_team_month_goal_cents := pg_catalog.round(
    coalesce(
      nullif(v_workspace #>> '{goals,month,target}', '')::numeric,
      nullif(v_workspace->>'monthly_goal', '')::numeric,
      0
    ) * 100
  )::bigint;
  v_team_month_actual_cents := greatest(
    pg_catalog.round(
      coalesce(
        nullif(v_workspace #>> '{goals,month,actual}', '')::numeric,
        0
      ) * 100
    )::bigint,
    0
  );
  v_team_week_actual_cents := greatest(
    pg_catalog.round(
      coalesce(
        nullif(v_workspace #>> '{goals,week,actual}', '')::numeric,
        0
      ) * 100
    )::bigint,
    0
  );
  v_team_today_actual_cents := greatest(
    pg_catalog.round(
      coalesce(
        nullif(v_workspace #>> '{goals,today,actual}', '')::numeric,
        0
      ) * 100
    )::bigint,
    0
  );
  v_team_week_actual_before_today_cents := greatest(
    v_team_week_actual_cents - v_team_today_actual_cents,
    0
  );
  v_team_month_opening_balance_cents := greatest(
    v_team_month_goal_cents - greatest(
      v_team_month_actual_cents - v_team_today_actual_cents,
      0
    ),
    0
  );
  if v_configured and v_remaining_workdays_in_month = 0 then
    v_unallocated_month_balance_cents := greatest(
      v_team_month_goal_cents - v_team_month_actual_cents,
      0
    );
  end if;

  -- Financial remainders use a stable identifier, independently of queue order.
  select
    coalesce(
      pg_catalog.array_agg(source.allocation_index order by source.ordinality),
      array[]::integer[]
    ),
    coalesce(
      pg_catalog.array_agg(source.enabled order by source.allocation_index),
      array[]::boolean[]
    ),
    coalesce(
      pg_catalog.array_agg(source.month_goal_cents order by source.allocation_index),
      array[]::bigint[]
    ),
    coalesce(
      pg_catalog.array_agg(source.month_actual_before_week_cents order by source.allocation_index),
      array[]::bigint[]
    ),
    coalesce(
      pg_catalog.array_agg(source.week_actual_before_today_cents order by source.allocation_index),
      array[]::bigint[]
    )
  into
    v_allocation_indexes,
    v_enabled,
    v_month_goal_cents,
    v_month_actual_before_week_cents,
    v_week_actual_before_today_cents
  from (
    select
      entries.ordinality,
      pg_catalog.row_number() over (
        order by
          case when nullif(entries.professional->>'id', '') is not null then 0 else 1 end,
          pg_catalog.lower(coalesce(entries.professional->>'id', '')),
          entries.ordinality
      )::integer as allocation_index,
      coalesce(
        nullif(
          entries.professional->>'good_morning_seller_enabled',
          ''
        )::boolean,
        true
      ) as enabled,
      pg_catalog.round(
        coalesce(
          nullif(entries.professional->>'goal_month', '')::numeric,
          nullif(entries.professional->>'goal_amount', '')::numeric,
          0
        ) * 100
      )::bigint as month_goal_cents,
      greatest(
        pg_catalog.round((
          coalesce(
            nullif(entries.professional->>'actual_month', '')::numeric,
            0
          )
          - coalesce(
            nullif(entries.professional->>'actual_week', '')::numeric,
            0
          )
        ) * 100)::bigint,
        0
      ) as month_actual_before_week_cents,
      greatest(
        pg_catalog.round((
          coalesce(
            nullif(entries.professional->>'actual_week', '')::numeric,
            0
          )
          - coalesce(
            nullif(entries.professional->>'actual_today', '')::numeric,
            0
          )
        ) * 100)::bigint,
        0
      ) as week_actual_before_today_cents
    from pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(v_workspace->'professionals') = 'array'
          then v_workspace->'professionals'
        else '[]'::jsonb
      end
    ) with ordinality as entries(professional, ordinality)
  ) as source;

  select
    coalesce(pg_catalog.array_agg(
      case
        when v_enabled[indexes.item_index] then greatest(
          v_month_goal_cents[indexes.item_index]
          - v_month_actual_before_week_cents[indexes.item_index],
          0
        )
        else 0::bigint
      end
      order by indexes.item_index
    ), array[]::bigint[]),
    coalesce(pg_catalog.sum(
      case
        when v_enabled[indexes.item_index] then greatest(
          v_month_goal_cents[indexes.item_index]
          - v_month_actual_before_week_cents[indexes.item_index],
          0
        )
        else 0::bigint
      end
    ), 0)::bigint,
    coalesce(pg_catalog.sum(
      case
        when v_enabled[indexes.item_index]
          then v_month_goal_cents[indexes.item_index]
        else 0
      end
    ), 0)::bigint,
    pg_catalog.count(*) filter (where v_enabled[indexes.item_index])::integer
  into
    v_month_gap_cents,
    v_total_month_gap_cents,
    v_total_enabled_month_goal_cents,
    v_enabled_count
  from pg_catalog.generate_subscripts(v_enabled, 1) as indexes(item_index);

  -- Re-plan the remaining part of the week from today's opening monthly
  -- balance. Past weekly sales are part of the total weekly target; today's
  -- new sales leave both this target and the daily target fixed intraday.
  if v_configured and v_enabled_count > 0
     and v_workdays_in_week > 0 then
    v_team_week_goal_cents := v_team_week_actual_before_today_cents;
    if v_remaining_workdays_in_month > 0
       and v_remaining_workdays_in_week > 0 then
      v_team_week_goal_cents := v_team_week_goal_cents + pg_catalog.round(
        v_team_month_opening_balance_cents::numeric
        * v_remaining_workdays_in_week::numeric
        / v_remaining_workdays_in_month::numeric
      )::bigint;
    end if;
  else
    v_team_week_goal_cents := 0;
  end if;

  select coalesce(pg_catalog.array_agg(
    case
      when v_total_month_gap_cents > 0 then v_month_gap_cents[indexes.item_index]
      when v_total_enabled_month_goal_cents > 0 and v_enabled[indexes.item_index]
        then v_month_goal_cents[indexes.item_index]
      when v_enabled[indexes.item_index] then 1::bigint
      else 0::bigint
    end
    order by indexes.item_index
  ), array[]::bigint[])
  into v_week_weights
  from pg_catalog.generate_subscripts(v_enabled, 1) as indexes(item_index);

  v_week_goal_cents := app_private.good_morning_seller_apportion_cents(
    v_team_week_goal_cents,
    v_week_weights
  );

  -- Today's target follows the monthly deficit at the start of the day,
  -- matching calculateMorningDailyTargetShares. Today's sales are excluded
  -- here; the configuration wrapper supplies its frozen opening snapshot.
  select
    coalesce(pg_catalog.array_agg(
      case
        when v_enabled[indexes.item_index] then greatest(
          v_month_goal_cents[indexes.item_index]
          - v_month_actual_before_week_cents[indexes.item_index]
          - v_week_actual_before_today_cents[indexes.item_index],
          0
        )
        else 0::bigint
      end
      order by indexes.item_index
    ), array[]::bigint[]),
    coalesce(pg_catalog.sum(
      case
        when v_enabled[indexes.item_index] then greatest(
          v_month_goal_cents[indexes.item_index]
          - v_month_actual_before_week_cents[indexes.item_index]
          - v_week_actual_before_today_cents[indexes.item_index],
          0
        )
        else 0::bigint
      end
    ), 0)::bigint
  into
    v_day_month_gap_cents,
    v_total_day_month_gap_cents
  from pg_catalog.generate_subscripts(v_enabled, 1) as indexes(item_index);

  if v_today_is_working_day
     and v_configured
     and v_enabled_count > 0
     and v_remaining_workdays_in_month > 0 then
    -- Divide the monthly balance directly: rounding a weekly quota first can
    -- otherwise add or lose a cent before the daily division.
    v_team_day_goal_cents := pg_catalog.round(
      v_team_month_opening_balance_cents::numeric
      / v_remaining_workdays_in_month::numeric
    )::bigint;
  else
    v_team_day_goal_cents := 0;
  end if;

  select coalesce(pg_catalog.array_agg(
    case
      when v_total_day_month_gap_cents > 0 then v_day_month_gap_cents[indexes.item_index]
      when v_total_enabled_month_goal_cents > 0 and v_enabled[indexes.item_index]
        then v_month_goal_cents[indexes.item_index]
      when v_enabled[indexes.item_index] then 1::bigint
      else 0::bigint
    end
    order by indexes.item_index
  ), array[]::bigint[])
  into v_day_weights
  from pg_catalog.generate_subscripts(v_enabled, 1) as indexes(item_index);

  v_day_goal_cents := app_private.good_morning_seller_apportion_cents(
    v_team_day_goal_cents,
    v_day_weights
  );

  -- Keep the original queue/display order without using it to break ties.
  select coalesce(
    pg_catalog.jsonb_agg(
      entries.professional || pg_catalog.jsonb_build_object(
        'goal_week',
          coalesce(
            v_week_goal_cents[v_allocation_indexes[entries.ordinality::integer]],
            0
          )::numeric / 100,
        'goal_today',
          coalesce(
            v_day_goal_cents[v_allocation_indexes[entries.ordinality::integer]],
            0
          )::numeric / 100
      )
      order by entries.ordinality
    ),
    '[]'::jsonb
  )
  into v_professionals
  from pg_catalog.jsonb_array_elements(
    case
      when pg_catalog.jsonb_typeof(v_workspace->'professionals') = 'array'
        then v_workspace->'professionals'
      else '[]'::jsonb
    end
  ) with ordinality as entries(professional, ordinality);

  v_goals := case
    when pg_catalog.jsonb_typeof(v_workspace->'goals') = 'object'
      then v_workspace->'goals'
    else '{}'::jsonb
  end;
  v_today_goal := case
    when pg_catalog.jsonb_typeof(v_goals->'today') = 'object'
      then v_goals->'today'
    else '{}'::jsonb
  end;
  v_week_goal := case
    when pg_catalog.jsonb_typeof(v_goals->'week') = 'object'
      then v_goals->'week'
    else '{}'::jsonb
  end;
  v_today_goal := v_today_goal || pg_catalog.jsonb_build_object(
    'target', v_team_day_goal_cents::numeric / 100
  );
  v_week_goal := v_week_goal || pg_catalog.jsonb_build_object(
    'target', v_team_week_goal_cents::numeric / 100
  );
  v_goals := v_goals || pg_catalog.jsonb_build_object(
    'today', v_today_goal,
    'week', v_week_goal
  );

  return v_workspace || pg_catalog.jsonb_build_object(
    'professionals', v_professionals,
    'goals', v_goals,
    'today_is_closed', v_today_is_closed,
    'today_is_working_day', v_today_is_working_day,
    'workdays_in_month', v_workdays_in_month,
    'workdays_in_week', v_workdays_in_week,
    'workdays_in_current_week', v_workdays_in_week,
    'remaining_workdays_in_week', v_remaining_workdays_in_week,
    'remaining_workdays_in_month', v_remaining_workdays_in_month,
    'workdays_in_month_from_week_start', v_workdays_from_week_start,
    'week_allocation_workdays', v_week_allocation_workdays,
    'month_allocation_workdays_from_week_start',
      v_month_allocation_workdays_from_week_start,
    -- Mantido para frontends anteriores confiarem nos alvos calculados pelo SQL.
    'goal_strategy', 'hierarchical_weekly_daily_team_balance_v1',
    -- Compatibility marker for the already-published frontend, which trusts
    -- these server targets. The explicit v3 marker identifies the real formula.
    'weekly_goal_strategy', 'remaining_month_nominal_week_quotas_v2',
    'goal_rebalance_strategy', 'remaining_month_opening_balance_v3',
    'daily_goal_strategy', 'remaining_month_opening_balance_v3',
    'working_calendar_strategy', 'monday_saturday_store_closed_days_v1',
    'has_unallocated_month_balance', v_unallocated_month_balance_cents > 0,
    'unallocated_month_balance', v_unallocated_month_balance_cents::numeric / 100
  );
end;
$$;

-- The cutoff helper restores live sales after calculating targets from its
-- opening snapshot. An exhausted calendar must expose the live monthly
-- deficit too, rather than the earlier snapshot's remaining balance.
create or replace function app_private.rebalance_good_morning_with_configuration_cutoff(
  p_workspace jsonb
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with rebalanced as materialized (
    select app_private.personalize_good_morning_individual_balances(
      app_private.rebalance_good_morning_with_configuration_cutoff_team_v1(
        p_workspace
      )
    ) as workspace
  ), live_balance as (
    select
      rebalanced.workspace,
      greatest(
        pg_catalog.round(coalesce(
          nullif(rebalanced.workspace #>> '{goals,month,target}', '')::numeric,
          nullif(rebalanced.workspace->>'monthly_goal', '')::numeric,
          0
        ) * 100)::bigint
        - pg_catalog.round(coalesce(
          nullif(rebalanced.workspace #>> '{goals,month,actual}', '')::numeric,
          0
        ) * 100)::bigint,
        0
      ) as remaining_month_cents
    from rebalanced
  )
  select case
    when coalesce(nullif(live_balance.workspace->>'configured', '')::boolean, false)
      and nullif(live_balance.workspace->>'remaining_workdays_in_month', '')::integer = 0
    then live_balance.workspace || pg_catalog.jsonb_build_object(
      'has_unallocated_month_balance', live_balance.remaining_month_cents > 0,
      'unallocated_month_balance', live_balance.remaining_month_cents::numeric / 100
    )
    else live_balance.workspace
  end
  from live_balance;
$$;

commit;
