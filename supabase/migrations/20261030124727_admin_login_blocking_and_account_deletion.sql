-- Bloqueio reversivel de login, separado das licencas e dos vinculos comerciais.
-- Corrige tambem a exclusao de atores de atendimentos ja cancelados.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

alter table public.app_users
  add column if not exists login_blocked boolean not null default false;
comment on column public.app_users.login_blocked is
  'Bloqueio administrativo do login. Preserva cadastro, licencas e acessos comerciais.';

create or replace function app_private.rpc_login(p_nick text, p_password text)
returns table (
  session_token text, expires_at timestamptz, user_id uuid, admin_id uuid,
  nick text, full_name text, role public.app_user_role, store_id uuid, store_name text
)
language plpgsql
security definer
set search_path = app_private, public, extensions
as $$
declare
  v_user public.app_users;
begin
  -- O mesmo lock usado no bloqueio garante que nenhum login concorrente
  -- consiga criar uma sessao depois da revogacao de todas as sessoes.
  select u.* into v_user
  from public.app_users u
  left join public.stores st on st.id = u.store_id
  where u.nick_key = app_private.normalize_nick(p_nick)
    and u.is_active = true
    and (u.role in ('admin', 'technician') or (st.id is not null and st.is_active = true))
  for update of u;

  if not found or v_user.password_hash <> crypt(coalesce(p_password, ''), v_user.password_hash) then
    raise exception 'Nick ou senha invalidos.' using errcode = '28000';
  end if;
  if v_user.login_blocked then
    raise exception 'Login bloqueado pelo Admin. Entre em contato com o administrador.' using errcode = '28000';
  end if;
  return query select * from app_private.create_session_result(v_user.id);
end;
$$;

-- O gate juridico continua usando esta funcao; o bloqueio vale inclusive
-- para perfil, aceite de termos e RPCs que ignoram apenas o gate juridico.
create or replace function app_private.session_user_unchecked(p_session_token text)
returns table (
  user_id uuid, admin_user_id uuid, user_role public.app_user_role, user_store_id uuid
)
language plpgsql
security definer
set search_path = app_private, public, extensions
as $$
declare
  v_token_hash text;
begin
  if coalesce(p_session_token, '') = '' then
    raise exception 'Sessao obrigatoria.' using errcode = '28000';
  end if;
  v_token_hash := encode(digest(p_session_token, 'sha256'), 'hex');
  return query
  select u.id, coalesce(u.admin_user_id, u.id), u.role, u.store_id
  from public.app_sessions s
  join public.app_users u on u.id = s.user_id
  left join public.stores st on st.id = u.store_id
  where s.token_hash = v_token_hash
    and s.revoked_at is null
    and s.expires_at > now()
    and u.is_active = true
    and u.login_blocked = false
    and (u.role in ('admin', 'technician') or (st.id is not null and st.is_active = true))
  limit 1;
  if not found then
    raise exception 'Sessao invalida ou expirada.' using errcode = '28000';
  end if;
  update public.app_sessions set last_seen_at = now() where token_hash = v_token_hash;
end;
$$;

create or replace function app_private.rpc_list_account_login_statuses(p_session_token text)
returns table (account_type text, account_id uuid, login_blocked boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session record;
begin
  select * into v_session from app_private.session_user(p_session_token);
  if v_session.user_role::text <> 'admin' then
    raise exception 'Apenas o Admin pode consultar os bloqueios de login.' using errcode = '42501';
  end if;
  return query
  select 'technician'::text, u.id, u.login_blocked
  from public.app_users u
  where u.admin_user_id = v_session.admin_user_id
    and u.role::text = 'technician' and u.is_active = true
  union all
  select 'store'::text, st.id, u.login_blocked
  from public.stores st
  join public.app_users u on u.store_id = st.id and u.admin_user_id = st.admin_user_id
  where st.admin_user_id = v_session.admin_user_id and st.is_active = true
    and u.role::text = 'store' and u.is_active = true;
end;
$$;

create or replace function public.lc_list_account_login_statuses(p_session_token text)
returns table (account_type text, account_id uuid, login_blocked boolean)
language sql
security invoker
set search_path = ''
as $$
  select * from app_private.rpc_list_account_login_statuses(p_session_token);
$$;

create or replace function app_private.rpc_set_account_login_blocked(
  p_session_token text, p_account_type text, p_account_id uuid, p_blocked boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session record;
  v_user_id uuid;
begin
  select * into v_session from app_private.session_user(p_session_token);
  if v_session.user_role::text <> 'admin' then
    raise exception 'Apenas o Admin pode bloquear ou desbloquear logins.' using errcode = '42501';
  end if;
  if p_account_type is null or p_account_type not in ('store', 'technician')
     or p_account_id is null or p_blocked is null then
    raise exception 'Informe a conta e o estado de bloqueio do login.' using errcode = '22023';
  end if;
  select u.id into v_user_id
  from public.app_users u
  left join public.stores st on st.id = u.store_id and st.admin_user_id = u.admin_user_id
  where u.admin_user_id = v_session.admin_user_id
    and u.is_active = true
    and (
      (p_account_type = 'technician' and u.role::text = 'technician' and u.id = p_account_id)
      or (p_account_type = 'store' and u.role::text = 'store'
          and st.id = p_account_id and st.is_active = true)
    )
  for update of u;
  if not found then
    raise exception 'Login nao encontrado nesta conta.' using errcode = 'P0002';
  end if;
  update public.app_users set login_blocked = p_blocked where id = v_user_id;
  if p_blocked then
    -- A revogacao tambem invalida as capabilities de Realtime existentes.
    update public.app_sessions set revoked_at = coalesce(revoked_at, pg_catalog.now())
    where user_id = v_user_id and revoked_at is null;
  end if;
  return pg_catalog.jsonb_build_object(
    'account_type', p_account_type, 'account_id', p_account_id, 'login_blocked', p_blocked
  );
end;
$$;

create or replace function public.lc_set_account_login_blocked(
  p_session_token text, p_account_type text, p_account_id uuid, p_blocked boolean
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app_private.rpc_set_account_login_blocked(p_session_token, p_account_type, p_account_id, p_blocked);
$$;

-- A exclusao de uma conta limpa as FKs created_by/updated_by por SET NULL.
-- Isso nao e uma edicao comercial nem pode modificar o cancelamento.
create or replace function app_private.prevent_canceled_attendance_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.canceled_at is not null
     and pg_catalog.pg_trigger_depth() > 1
     and (pg_catalog.to_jsonb(new) - array['created_by', 'updated_by'])
       = (pg_catalog.to_jsonb(old) - array['created_by', 'updated_by'])
     and (new.created_by is not distinct from old.created_by
       or (new.created_by is null and old.created_by is not null
         and not exists (select 1 from public.app_users u where u.id = old.created_by)))
     and (new.updated_by is not distinct from old.updated_by
       or (new.updated_by is null and old.updated_by is not null
         and not exists (select 1 from public.app_users u where u.id = old.updated_by))) then
    return new;
  end if;
  if (old.canceled_at is not null or new.canceled_at is distinct from old.canceled_at)
     and coalesce(pg_catalog.current_setting('app_private.attendance_cancel_write', true), '') <> '1' then
    raise exception 'Atendimento cancelado não pode ser alterado.';
  end if;
  if old.canceled_at is not null and new.canceled_at is null then
    raise exception 'O cancelamento de atendimento é permanente.';
  end if;
  return new;
end;
$$;

create or replace function app_private.rpc_delete_store_permanently(
  p_session_token text, p_store_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session record;
begin
  select * into v_session from app_private.session_user(p_session_token);
  if v_session.user_role::text <> 'admin' then
    raise exception 'Apenas o Admin pode excluir um cliente permanentemente.';
  end if;
  -- Mesmo lock das escritas do modulo, antes de bloquear a linha da loja.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'attendance:store-edit:' || p_store_id::text, 0
  ));
  perform 1 from public.stores st
  where st.id = p_store_id and st.admin_user_id = v_session.admin_user_id
  for update;
  if not found then raise exception 'Cliente nao encontrado.'; end if;

  update public.app_sessions s
  set revoked_at = coalesce(s.revoked_at, pg_catalog.now())
  from public.app_users u
  where s.user_id = u.id and u.store_id = p_store_id
    and u.admin_user_id = v_session.admin_user_id and s.revoked_at is null;

  -- Evita SET NULL de profissionais/leads/prospeccoes em atendimentos
  -- cancelados durante cascatas. Os tres historicos privados nao tem FK
  -- destrutiva e continuam preservados, assim como as evidencias juridicas.
  delete from public.attendances a
  where a.store_id = p_store_id and a.admin_user_id = v_session.admin_user_id;
  delete from public.stores st
  where st.id = p_store_id and st.admin_user_id = v_session.admin_user_id;
  return true;
end;
$$;

revoke all on function app_private.session_user_unchecked(text) from public, anon, authenticated;
revoke all on function app_private.prevent_canceled_attendance_mutation() from public, anon, authenticated;
revoke all on function app_private.rpc_list_account_login_statuses(text) from public, anon, authenticated;
revoke all on function app_private.rpc_set_account_login_blocked(text, text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.lc_list_account_login_statuses(text) from public;
revoke all on function public.lc_set_account_login_blocked(text, text, uuid, boolean) from public;
grant execute on function app_private.rpc_list_account_login_statuses(text) to anon, authenticated;
grant execute on function app_private.rpc_set_account_login_blocked(text, text, uuid, boolean) to anon, authenticated;
grant execute on function public.lc_list_account_login_statuses(text) to anon, authenticated;
grant execute on function public.lc_set_account_login_blocked(text, text, uuid, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
