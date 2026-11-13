-- Regression for remaining_month_opening_balance_v3 after migration 20261113144514.
-- Only aggregate reference amounts and synthetic seller aliases; no tenant IDs.
begin;

do $month_opening_regression$
declare
  v_reference jsonb := '{
    "configured":true,"today":"2026-11-13",
    "week_start":"2026-11-09","week_end":"2026-11-15",
    "closed_days":[{"date":"2026-11-02"},{"date":"2026-11-20"}],
    "goals":{"month":{"target":97230,"actual":41590},
      "week":{"actual":24456},"today":{"actual":1735}},
    "professionals":[{"id":"seller-a","name":"Synthetic aggregate",
      "good_morning_seller_enabled":true,"goal_month":97230,"goal_amount":97230,
      "actual_month":41590,"actual_week":24456,"actual_today":1735}]
  }'::jsonb;
  v_result jsonb;
  v_changed jsonb;
  v_two_sellers jsonb;
  v_rounded jsonb;
  v_rotated jsonb;
  v_snapshot jsonb;
  v_sum bigint;
begin
  -- 17134 before this week + 22721 Monday-Thursday = 39855 before today.
  -- Opening balance: 97230 - 39855 = 57375 over 14 open days.
  -- Daily: 57375 / 14 = 4098.21. Weekly: 22721 + 57375 * 2 / 14 = 30917.43.
  v_result := app_private.rebalance_good_morning_with_configuration_cutoff(v_reference);
  if (v_result #>> '{goals,today,target}')::numeric is distinct from 4098.21
     or (v_result #>> '{goals,week,target}')::numeric is distinct from 30917.43
     or (v_result #>> '{individual_remaining_totals_cents,today}')::bigint is distinct from 236321
     or (v_result #>> '{individual_remaining_totals_cents,week}')::bigint is distinct from 646143
     or (v_result #>> '{individual_remaining_totals_cents,month}')::bigint is distinct from 5564000
     or (v_result->>'remaining_workdays_in_month')::integer is distinct from 14
     or (v_result->>'remaining_workdays_in_week')::integer is distinct from 2
     or v_result->>'goal_rebalance_strategy' is distinct from 'remaining_month_opening_balance_v3'
     or v_result->>'daily_goal_strategy' is distinct from 'remaining_month_opening_balance_v3'
     or v_result->>'weekly_goal_strategy' is distinct from 'remaining_month_nominal_week_quotas_v2' then
    raise exception 'Opening monthly balance did not produce the expected reference daily target';
  end if;

  -- Participant count affects individual shares, never the collective target.
  v_two_sellers := v_reference || '{"professionals":[
    {"id":"seller-a","good_morning_seller_enabled":true,"goal_month":48615,
      "goal_amount":48615,"actual_month":20795,"actual_week":12228,"actual_today":867.50},
    {"id":"seller-b","good_morning_seller_enabled":true,"goal_month":48615,
      "goal_amount":48615,"actual_month":20795,"actual_week":12228,"actual_today":867.50}
  ]}'::jsonb;
  v_two_sellers := app_private.rebalance_good_morning_with_configuration_cutoff(v_two_sellers);
  select sum((seller.value->>'goal_today_target_cents')::bigint)
  into v_sum from jsonb_array_elements(v_two_sellers->'professionals') seller(value);
  if (v_two_sellers #>> '{goals,today,target}')::numeric is distinct from 4098.21
     or v_sum is distinct from 409821 then
    raise exception 'Adding a second seller divided or lost cents from the team daily target';
  end if;

  -- A new sale during the day consumes the target without moving it.
  v_changed := jsonb_set(v_reference, '{goals,month,actual}', '41690');
  v_changed := jsonb_set(v_changed, '{goals,week,actual}', '24556');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '1835');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_month}', '41690');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_week}', '24556');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '1835');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 4098.21
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 30917.43
     or (v_changed #>> '{individual_remaining_totals_cents,today}')::bigint is distinct from 226321 then
    raise exception 'An intraday sale moved the daily or weekly opening target';
  end if;

  -- The next day carries yesterday's shortfall: 55640 over 13 days = 4280.
  v_changed := jsonb_set(v_reference, '{today}', '"2026-11-14"');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '0');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '0');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 4280
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 28736
     or (v_changed->>'remaining_workdays_in_month')::integer is distinct from 13 then
    raise exception 'The next day did not redistribute the monthly shortfall';
  end if;

  -- Any future closed day in the month reduces the daily divisor, preserving sales.
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_reference || '{"closed_days":[{"date":"2026-11-02"},{"date":"2026-11-17"},{"date":"2026-11-20"}]}'::jsonb
  );
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 4413.46
     or (v_changed #>> '{goals,month,actual}')::numeric is distinct from 41590 then
    raise exception 'A future-week closure did not increase the daily target or lost sales';
  end if;
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_reference || '{"closed_days":[{"date":"2026-11-02"},{"date":"2026-11-10"},{"date":"2026-11-20"}]}'::jsonb
  );
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 4098.21 then
    raise exception 'A past holiday was charged again in remaining days';
  end if;

  -- Divide monthly cents directly. Rounding the weekly share first gives
  -- round(0.67 / 2, 2) = 0.34, but round(1.00 / 3, 2) must be 0.33.
  v_rounded := '{"configured":true,"today":"2026-08-28","closed_days":[],
    "goals":{"month":{"target":1,"actual":0},"week":{"actual":0},"today":{"actual":0}},
    "professionals":[
      {"id":"seller-b","good_morning_seller_enabled":true,"goal_month":0.50,"goal_amount":0.50},
      {"id":"seller-a","good_morning_seller_enabled":true,"goal_month":0.50,"goal_amount":0.50}
    ]}'::jsonb;
  v_result := app_private.rebalance_good_morning_with_configuration_cutoff(v_rounded);
  v_rotated := app_private.rebalance_good_morning_with_configuration_cutoff(
    v_rounded || jsonb_build_object('professionals', jsonb_build_array(
      v_rounded #> '{professionals,1}', v_rounded #> '{professionals,0}'
    ))
  );
  if (v_result #>> '{goals,today,target}')::numeric is distinct from 0.33
     or (v_result #>> '{goals,week,target}')::numeric is distinct from 0.67
     or (v_result #>> '{professionals,0,goal_today_target_cents}')::bigint is distinct from 16
     or (v_result #>> '{professionals,1,goal_today_target_cents}')::bigint is distinct from 17
     or (v_rotated #>> '{professionals,0,goal_today_target_cents}')::bigint is distinct from 17
     or (v_rotated #>> '{professionals,1,goal_today_target_cents}')::bigint is distinct from 16 then
    raise exception 'Double rounding or queue order changed daily cents';
  end if;

  -- The opening configuration snapshot already includes today's earlier sales.
  v_snapshot := v_reference || '{
    "configuration_actual_snapshot_active":true,
    "actual_month_at_configuration":41590,"actual_week_at_configuration":24456,
    "actual_today_before_configuration":1735
  }'::jsonb;
  v_snapshot := jsonb_set(v_snapshot, '{professionals,0,actual_month_at_configuration}', '41590');
  v_snapshot := jsonb_set(v_snapshot, '{professionals,0,actual_week_at_configuration}', '24456');
  v_snapshot := jsonb_set(v_snapshot, '{professionals,0,actual_today_before_configuration}', '1735');
  v_snapshot := app_private.rebalance_good_morning_with_configuration_cutoff(v_snapshot);
  if (v_snapshot #>> '{goals,today,target}')::numeric is distinct from 3974.29
     or (v_snapshot #>> '{individual_remaining_totals_cents,today}')::bigint is distinct from 397429
     or (v_snapshot #>> '{goals,today,actual}')::numeric is distinct from 1735 then
    raise exception 'Initial configuration sales were deducted twice';
  end if;

  -- Sunday has no daily quota, while its completed trading week retains its
  -- actual-before-today baseline instead of showing all sales as false surplus.
  v_changed := jsonb_set(v_reference, '{today}', '"2026-11-15"');
  v_changed := jsonb_set(v_changed, '{goals,week,actual}', '3000');
  v_changed := jsonb_set(v_changed, '{goals,today,actual}', '0');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_week}', '3000');
  v_changed := jsonb_set(v_changed, '{professionals,0,actual_today}', '0');
  v_changed := app_private.rebalance_good_morning_with_configuration_cutoff(v_changed);
  if (v_changed #>> '{goals,today,target}')::numeric is distinct from 0
     or (v_changed #>> '{goals,week,target}')::numeric is distinct from 3000 then
    raise exception 'Sunday created a daily quota or lost the completed weekly baseline';
  end if;
end;
$month_opening_regression$;

rollback;
