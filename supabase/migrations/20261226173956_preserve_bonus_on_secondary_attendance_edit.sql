begin;

-- Só sincronize outra compra quando a edição de fato transferir a origem
-- da conversão. Uma compra já atribuída a outro atendimento mantém seu bônus.
do $migration$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app_private.reconcile_prospection_from_attendances(uuid,uuid,uuid,uuid,uuid,boolean,boolean,boolean)'::regprocedure
  );
  v_previous text := $source$
  if coalesce(p_reconcile_purchase, false)
     and v_purchase_source_id is not null
     and v_purchase_source_id <> p_edit_attendance_id then
    update public.attendances attendance$source$;
  v_replacement text := pg_catalog.replace(
    v_previous,
    '     and v_purchase_source_id is not null',
    E'     and (v_purchase_owned or v_purchase_claimed)\n     and v_purchase_source_id is not null'
  );
begin
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  if pg_catalog.strpos(v_definition, v_previous) = 0 then
    raise exception 'Não foi possível localizar a sincronização do atendimento que originou a compra.';
  end if;

  execute pg_catalog.replace(v_definition, v_previous, v_replacement);
end;
$migration$;

commit;
