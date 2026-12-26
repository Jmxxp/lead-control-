begin;

-- A edição de data reutiliza o atendente gravado. Se a equipe renomeou ou
-- arquivou essa pessoa, a edição preserva o vínculo e o nome da época.
do $migration$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app_private.rpc_update_attendance_v1(text,uuid,uuid,text,date,text,text,text,text,text,numeric,numeric,text,timestamptz)'::regprocedure
  );
  v_previous text := $source$
      select professionals.id, professionals.name
      into v_professional_id, v_professional_name
      from public.prospection_professionals professionals
      where professionals.id = v_existing.professional_id$source$;
  v_replacement text := pg_catalog.replace(
    v_previous,
    'select professionals.id, professionals.name',
    'select professionals.id, v_existing.professional_name_snapshot'
  );
begin
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  if pg_catalog.strpos(v_definition, v_previous) = 0 then
    raise exception 'Não foi possível localizar o trecho que preserva o vínculo do atendente.';
  end if;

  execute pg_catalog.replace(v_definition, v_previous, v_replacement);
end;
$migration$;

commit;
