-- Deterministic regression after 20261113144514. No tenant data or sessions.
-- The SQL calculation functions run against synthetic JSON; all work rolls back.
begin;

do $calculation_regression$
declare
  v_base jsonb := '{
    "configured":true,"today":"2026-09-02",
    "week_start":"2026-09-01","week_end":"2026-09-06","closed_days":[],
    "goals":{"month":{"target":130800,"actual":18454},
      "week":{"actual":18454},"today":{"actual":3000}},
    "professionals":[
      {"id":"a","good_morning_seller_enabled":true,"goal_amount":65400,
        "goal_month":65400,"actual_month":4139,"actual_week":4139,"actual_today":1000},
      {"id":"b","good_morning_seller_enabled":true,"goal_amount":65400,
        "goal_month":65400,"actual_month":14315,"actual_week":14315,"actual_today":2000},
      {"id":"paused","good_morning_seller_enabled":false,"goal_amount":0,
        "goal_month":0,"actual_month":0,"actual_week":0,"actual_today":0}
    ]}'::jsonb;
  v_snapshot jsonb := '{
    "configured":true,"today":"2026-09-16",
    "week_start":"2026-09-14","week_end":"2026-09-20","closed_days":[],
    "configuration_actual_snapshot_active":true,
    "actual_month_at_configuration":9000,"actual_week_at_configuration":3000,
    "actual_today_before_configuration":1000,
    "goals":{"month":{"target":26000,"actual":9000},
      "week":{"actual":3000},"today":{"actual":1000}},
    "professionals":[
      {"id":"a","good_morning_seller_enabled":true,"goal_amount":13000,
        "goal_month":13000,"actual_month":4500,"actual_week":1500,"actual_today":700,
        "actual_month_at_configuration":4500,"actual_week_at_configuration":1500,
        "actual_today_before_configuration":700},
      {"id":"b","good_morning_seller_enabled":true,"goal_amount":13000,
        "goal_month":13000,"actual_month":4500,"actual_week":1500,"actual_today":300,
        "actual_month_at_configuration":4500,"actual_week_at_configuration":1500,
        "actual_today_before_configuration":300}
    ]}'::jsonb;
  v_result jsonb;
  v_changed jsonb;
  v_rotated jsonb;
  v_holiday jsonb;
  v_projection jsonb;
  v_rotated_projection jsonb;
  v_period text;
  v_target_sum bigint;
  v_remaining_sum bigint;
begin
  v_result := app_private.rebalance_good_morning_with_configuration_cutoff(v_base);

  -- The opening monthly balance is 115346 over 25 remaining open days.
  -- Individual shares use each seller's monthly deficit at the start of today.
  if (v_result #>> '{goals,today,target}')::numeric is distinct from 4613.84
     or (v_result #>> '{goals,week,target}')::numeric is distinct from 33909.36
     or (v_result #>> '{professionals,0,goal_today_target_cents}')::bigint is distinct from 249044
     or (v_result #>> '{professionals,1,goal_today_target_cents}')::bigint is distinct from 212340
     or v_result->>'goal_rebalance_strategy' is distinct from 'remaining_month_opening_balance_v3'
     or v_result->>'daily_goal_strategy' is distinct from 'remaining_month_opening_balance_v3' then
    raise exception 'Daily SQL shares differ from monthly opening deficits: %', v_result;
  end if;

  -- Check every target and remaining sum in cents, including the disabled row.
  foreach v_period in array array['today','week','month'] loop
    select
      sum((entry.value->>('goal_' || v_period || '_target_cents'))::bigint),
      sum((entry.value->>('remaining_' || v_period || '_cents'))::bigint)
    into v_target_sum, v_remaining_sum
    from jsonb_array_elements(v_result->'professionals') entry(value);
    if v_target_sum is null or v_remaining_sum is null
       or v_target_sum is distinct from round((v_result #>> array['goals',v_period,'target'])::numeric * 100)::bigint
       or v_remaining_sum is distinct from (v_result #>> array['individual_remaining_totals_cents',v_period])::bigint
       or (v_result #>> array['professionals','2','goal_' || v_period || '_target_cents'])::bigint is distinct from 0
       or (v_result #>> array['professionals','2','remaining_' || v_period || '_cents'])::bigint is distinct from 0 then
      raise exception 'Individual totals or disabled participant diverge for %', v_period;
    end if;
  end loop;

  -- Changing queue order must not change financial targets or balances.
  v_rotated := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_base || jsonb_build_object('professionals', jsonb_build_array(
      v_base #> '{professionals,1}', v_base #> '{professionals,2}', v_base #> '{professionals,0}'
    ))
  );
  select jsonb_object_agg(entry.value->>'id', entry.value)
  into v_projection from jsonb_array_elements(v_result->'professionals') entry(value);
  select jsonb_object_agg(entry.value->>'id', entry.value)
  into v_rotated_projection from jsonb_array_elements(v_rotated->'professionals') entry(value);
  if v_projection is distinct from v_rotated_projection
     or v_rotated #>> '{professionals,0,id}' is distinct from 'b'
     or v_rotated #>> '{professionals,1,id}' is distinct from 'paused'
     or v_rotated #>> '{professionals,2,id}' is distinct from 'a' then
    raise exception 'Changing queue order changed financial shares or response order';
  end if;

  -- Today's sale reduces remaining balances but does not move today's target.
  v_changed := jsonb_set(v_base, '{goals,month,actual}', '18854');
  v_changed := jsonb_set(v_changed, '{goals,week,actual}', '18854');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '3400');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_month}', '4539');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_week}', '4539');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '1400');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if v_changed #> '{goals,today,target}' is distinct from v_result #> '{goals,today,target}'
     or v_changed #> '{professionals,0,goal_today_target_cents}' is distinct from v_result #> '{professionals,0,goal_today_target_cents}'
     or v_changed #> '{professionals,1,goal_today_target_cents}' is distinct from v_result #> '{professionals,1,goal_today_target_cents}' then
    raise exception 'An intraday sale moved daily targets';
  end if;

  -- A past holiday changes open-day counters, preserving the weekly quota.
  -- Since the day already passed, today's remaining open-day divisor is equal.
  -- Existing sales on that day stay included.
  v_holiday := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_base || '{"closed_days":[{"date":"2026-09-01","reason":"Retroactive holiday"}]}'::jsonb
  );
  if (v_holiday->>'workdays_in_month')::integer is distinct from 25
     or (v_holiday->>'workdays_in_week')::integer is distinct from 4
     or (v_holiday->>'week_allocation_workdays')::integer is distinct from 5
     or (v_holiday->>'month_allocation_workdays_from_week_start')::integer is distinct from 26
     or v_holiday->>'weekly_goal_strategy' is distinct from 'remaining_month_nominal_week_quotas_v2'
     or (v_holiday #>> '{goals,week,target}')::numeric is distinct from 33909.36
     or (v_holiday #>> '{goals,today,target}')::numeric is distinct from 4613.84
     or v_holiday #> '{goals,month,actual}' is distinct from v_result #> '{goals,month,actual}'
     or v_holiday #> '{goals,week,actual}' is distinct from v_result #> '{goals,week,actual}' then
    raise exception 'Retroactive holiday failed to recalculate or changed sales';
  end if;

  -- The same operation also works on the first configuration day with a cutoff.
  v_result := app_private.rebalance_good_morning_with_configuration_cutoff(v_snapshot);
  v_holiday := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || '{"closed_days":[{"date":"2026-09-14","reason":"Retroactive holiday"}]}'::jsonb
  );
  if (v_result #>> '{goals,today,target}')::numeric is distinct from 1307.69
     or (v_holiday #>> '{goals,week,target}')::numeric is distinct from 8230.77
     or (v_holiday #>> '{goals,today,target}')::numeric is distinct from 1307.69
     or (v_holiday #>> '{individual_remaining_totals_cents,today}')::bigint is distinct from 130769
     or (v_holiday #>> '{goals,today,actual}')::numeric is distinct from 1000
     or (v_holiday->>'initial_configuration_cutoff_applied')::boolean is distinct from true then
    raise exception 'Retroactive holiday failed with the initial configuration snapshot';
  end if;

  -- Removing a future open day increases the daily target and replans the
  -- remaining weekly share from the same monthly opening balance.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || '{"closed_days":[{"date":"2026-09-17","reason":"Future holiday"}]}'::jsonb
  );
  if (v_changed #>> '{goals,week,target}')::numeric is distinct from 7250
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 1416.67
     or (v_changed->>'remaining_workdays_in_week')::integer is distinct from 3
     or (v_changed->>'workdays_in_week')::integer is distinct from 5
     or (v_changed->>'week_allocation_workdays')::integer is distinct from 6
     or (v_changed->>'month_allocation_workdays_from_week_start')::integer is distinct from 15
     or (v_changed #>> '{goals,month,actual}')::numeric is distinct from 9000 then
    raise exception 'A future holiday failed to replan the week or raise the daily target';
  end if;

  -- A holiday in an already settled prior week changes the monthly calendar,
  -- not the remaining days or sales balance used by this week's daily quota.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || '{"closed_days":[{"date":"2026-09-07","reason":"Prior week"}]}'::jsonb
  );
  if (v_changed->>'workdays_in_month')::integer is distinct from 25
     or v_changed #> '{goals,today,target}' is distinct from v_result #> '{goals,today,target}' then
    raise exception 'A past settled week changed the current remaining-days calculation';
  end if;

  -- Closing today zeros its quota but preserves the full operational revenue.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || '{"closed_days":[{"date":"2026-09-16","reason":"Closed today"}]}'::jsonb
  );
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 0
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 7250
     or (v_changed #>> '{goals,today,actual}')::numeric is distinct from 1000
     or (v_changed->>'today_is_working_day')::boolean is distinct from false then
    raise exception 'A closed day retained a daily quota or lost revenue';
  end if;

  -- A completely closed current week has no weekly quota; real sales recorded
  -- during closures still reduce the monthly balance and remain in the payload.
  select jsonb_agg(jsonb_build_object('date', to_char(day_value,'YYYY-MM-DD')))
  into v_projection
  from generate_series(date '2026-09-14', date '2026-09-19', interval '1 day') generated(day_value);
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || jsonb_build_object('closed_days', v_projection)
  );
  if (v_changed->>'week_allocation_workdays')::integer is distinct from 0
     or (v_changed->>'month_allocation_workdays_from_week_start')::integer is distinct from 9
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 0
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 0
     or (v_changed #>> '{goals,month,actual}')::numeric is distinct from 9000
     or (v_changed #>> '{goals,week,actual}')::numeric is distinct from 3000 then
    raise exception 'A fully closed current week retained a quota or lost its real sales';
  end if;

  -- A holiday in a future week also reduces remaining monthly open days.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || '{"closed_days":[{"date":"2026-09-22","reason":"Future partial closure"}]}'::jsonb
  );
  if (v_changed->>'month_allocation_workdays_from_week_start')::integer is distinct from 15
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 8666.67
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 1416.67 then
    raise exception 'A future-week holiday did not redistribute the monthly opening balance';
  end if;

  -- Closing a whole future week redistributes its share before that week starts.
  select jsonb_agg(jsonb_build_object('date', to_char(day_value,'YYYY-MM-DD')))
  into v_projection
  from generate_series(date '2026-09-21', date '2026-09-26', interval '1 day') generated(day_value);
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || jsonb_build_object('closed_days', v_projection)
  );
  if (v_changed->>'month_allocation_workdays_from_week_start')::integer is distinct from 9
     or (v_changed->>'remaining_workdays_in_month')::integer is distinct from 7
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 12714.29
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 2428.57 then
    raise exception 'A fully closed future week retained a monthly share';
  end if;

  -- A fully closed future week must not reserve a quota that the last open
  -- week cannot absorb. November 30 is a one-day partial week, here all closed.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff('{
    "configured":true,"today":"2026-11-23",
    "week_start":"2026-11-23","week_end":"2026-11-29",
    "closed_days":[{"date":"2026-11-30","reason":"Fully closed last week"}],
    "goals":{"month":{"target":7000,"actual":0},"week":{"actual":0},"today":{"actual":0}},
    "professionals":[{"id":"a","good_morning_seller_enabled":true,
      "goal_amount":7000,"goal_month":7000,"actual_month":0,"actual_week":0,"actual_today":0}]
  }'::jsonb);
  if (v_changed->>'week_allocation_workdays')::integer is distinct from 6
     or (v_changed->>'month_allocation_workdays_from_week_start')::integer is distinct from 6
     or (v_changed->>'remaining_workdays_in_month')::integer is distinct from 6
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 7000
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 1166.67 then
    raise exception 'A fully closed future partial week silently retained monthly quota';
  end if;

  -- All remaining weekdays closed: expose the unallocated monthly balance.
  select jsonb_agg(jsonb_build_object('date', to_char(day_value,'YYYY-MM-DD')))
  into v_projection
  from generate_series(date '2026-09-16', date '2026-09-30', interval '1 day') generated(day_value)
  where extract(isodow from day_value)::integer between 1 and 6;
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_snapshot || jsonb_build_object('closed_days', v_projection)
  );
  if (v_changed->>'remaining_workdays_in_month')::integer is distinct from 0
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 0
     or (v_changed->>'has_unallocated_month_balance')::boolean is distinct from true
     or (v_changed->>'unallocated_month_balance')::numeric is distinct from 17000 then
    raise exception 'A calendar without future open days hid the monthly deficit';
  end if;

  -- Targets stay frozen on configuration day, but a later sale must reduce
  -- the exhausted-calendar warning using live revenue restored by the cutoff.
  v_changed := v_snapshot || jsonb_build_object('closed_days', v_projection);
  v_changed := jsonb_set(v_changed, '{goals,month,actual}', '10000');
  v_changed := jsonb_set(v_changed, '{goals,week,actual}', '4000');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '2000');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_month}', '5500');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_week}', '2500');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '1700');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if (v_changed #>> '{goals,month,actual}')::numeric is distinct from 10000
     or (v_changed->>'actual_month_at_configuration')::numeric is distinct from 9000
     or (v_changed->>'unallocated_month_balance')::numeric is distinct from 16000
     or (v_changed->>'has_unallocated_month_balance')::boolean is distinct from true
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 0 then
    raise exception 'An exhausted calendar used frozen rather than live monthly revenue';
  end if;

  -- Reaching the monthly goal clears the warning even though the opening
  -- snapshot still has a deficit and no working days remain.
  v_changed := jsonb_set(v_changed, '{goals,month,actual}', '26000');
  v_changed := jsonb_set(v_changed, '{goals,week,actual}', '20000');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '18000');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_month}', '21500');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_week}', '18500');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '17700');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if (v_changed->>'unallocated_month_balance')::numeric is distinct from 0
     or (v_changed->>'has_unallocated_month_balance')::boolean is distinct from false
     or (v_changed->>'actual_month_at_configuration')::numeric is distinct from 9000
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 0 then
    raise exception 'Meeting the monthly goal left a stale exhausted-calendar warning';
  end if;

  -- Normalization must accept a past weekday within the same month.
  if app_private.normalize_good_morning_seller_closed_days(
    '[{"date":"2026-09-01","reason":""}]'::jsonb, date '2026-09-01'
  ) is distinct from '[{"date":"2026-09-01","reason":"Sem expediente"}]'::jsonb then
    raise exception 'A retroactive closed day failed normalization';
  end if;

  -- Missing week bounds use the real ISO Sunday, even when the month begins
  -- on Tuesday. Adding six days to the clipped month start would cross Monday.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff('{
    "configured":true,"today":"2026-09-01","closed_days":[],
    "goals":{"month":{"target":26000,"actual":0},"week":{"actual":0},"today":{"actual":0}},
    "professionals":[{"id":"a","good_morning_seller_enabled":true,
      "goal_amount":26000,"goal_month":26000,"actual_month":0,"actual_week":0,"actual_today":0}]
  }'::jsonb);
  if (v_changed->>'workdays_in_week')::integer is distinct from 5
     or (v_changed->>'remaining_workdays_in_week')::integer is distinct from 5
     or (v_changed->>'week_allocation_workdays')::integer is distinct from 5
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 5000
     or (v_changed #>> '{goals,today,target}')::numeric is distinct from 1000 then
    raise exception 'Missing week bounds crossed the ISO week at the month boundary';
  end if;
end;
$calculation_regression$;

rollback;
