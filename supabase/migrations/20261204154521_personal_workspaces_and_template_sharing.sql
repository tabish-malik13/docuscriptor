-- Personal partitions reuse the existing document quotas and private storage paths.
-- Legacy shared documents and their object keys stay in their original partitions.
create table docuscripter_private.personal_workspaces (
  user_id uuid primary key references auth.users(id) on delete cascade,
  scope_id uuid not null unique references public.ds_tenants(id)
);
create table docuscripter_private.personal_signouts (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade
);
create index ds_personal_signouts_user on docuscripter_private.personal_signouts(user_id);
create table docuscripter_private.template_shares (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.ds_documents(id) on delete cascade,
  email text not null check(length(email) <= 254 and email = lower(btrim(email))),
  sender_email text not null,
  expires timestamptz not null default now() + interval '7 days',
  claimed_by uuid references auth.users(id) on delete cascade,
  accepted_at timestamptz
);
create index ds_template_shares_template on docuscripter_private.template_shares(template_id);
create index ds_template_shares_inbox on docuscripter_private.template_shares(email,expires) where accepted_at is null;
create index ds_template_shares_claim on docuscripter_private.template_shares(claimed_by) where claimed_by is not null;
alter table docuscripter_private.personal_workspaces enable row level security;
alter table docuscripter_private.personal_signouts enable row level security;
alter table docuscripter_private.template_shares enable row level security;
revoke all on docuscripter_private.personal_workspaces,docuscripter_private.personal_signouts,docuscripter_private.template_shares from public,anon,authenticated,service_role;

create function docuscripter_private.personal_email() returns text
language sql stable security definer set search_path='' as $$
  select docuscripter_private.verified_email()
  where not exists(select 1 from docuscripter_private.personal_signouts e
    where e.session_id = ((select auth.jwt())->>'session_id')::uuid and e.user_id=(select auth.uid()))
$$;

-- The workspace ID identifies a storage partition only. It cannot confer access.
create or replace function docuscripter_private.tenant_role(p_tenant_id uuid) returns text
language sql stable security definer set search_path='' as $$
  select case when p.scope_id is not null then
    case when p.user_id=(select auth.uid()) and docuscripter_private.personal_email() is not null then 'owner' end
    else m.role end
  from (select p_tenant_id as id) s
  left join docuscripter_private.personal_workspaces p on p.scope_id=s.id
  left join public.ds_memberships m on m.tenant_id=s.id and m.user_id=(select auth.uid())
    and docuscripter_private.verified_email() is not null
$$;

create function docuscripter_private.personal_workspace() returns uuid
language plpgsql security definer set search_path='' as $$
declare v_user uuid := auth.uid(); v_scope uuid;
begin
  if docuscripter_private.personal_email() is null then
    raise exception 'Sign in with a verified account' using errcode='42501';
  end if;
  select scope_id into v_scope from docuscripter_private.personal_workspaces where user_id=v_user;
  if v_scope is not null then return v_scope; end if;
  perform 1 from auth.users where id=v_user for update;
  select scope_id into v_scope from docuscripter_private.personal_workspaces where user_id=v_user;
  if v_scope is null then
    v_scope := gen_random_uuid();
    insert into public.ds_tenants(id,name,slug) values(v_scope,'Personal workspace','acct-'||replace(v_scope::text,'-',''));
    insert into docuscripter_private.personal_workspaces values(v_user,v_scope);
  end if;
  return v_scope;
end $$;

create function docuscripter_private.end_personal_session() returns void
language plpgsql security definer set search_path='' as $$
declare v_session uuid := (auth.jwt()->>'session_id')::uuid; v_user uuid := auth.uid();
begin
  if v_session is null or v_user is null or docuscripter_private.verified_email() is null then
    raise exception 'Sign in with a verified account' using errcode='42501';
  end if;
  insert into docuscripter_private.personal_signouts(session_id,user_id) values(v_session,v_user) on conflict do nothing;
end $$;

-- Only the verified recipient can read the invited DOCX while saving their copy.
create function docuscripter_private.can_copy_template(p_key text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.ds_documents t
    join docuscripter_private.template_shares s on s.template_id=t.id
    where t.object_key=p_key and t.record_type='template' and t.status='ready'
      and s.claimed_by=(select auth.uid()) and s.email=(select docuscripter_private.personal_email())
      and s.expires>now() and s.accepted_at is null)
$$;
create policy ds_template_copy_read on storage.objects for select to authenticated
  using(bucket_id='ds-documents' and docuscripter_private.can_copy_template(name));

create function docuscripter_private.template_share(p_action text,p_template uuid,p_invite uuid,p_email text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_email text := docuscripter_private.personal_email();
  v_scope uuid;
  v_share docuscripter_private.template_shares;
  v_template public.ds_documents;
  v_copy public.ds_documents;
begin
  if v_user is null or v_email is null then raise exception 'Sign in with a verified account' using errcode='42501'; end if;
  if p_action='inbox' then
    return coalesce((select jsonb_agg(row_data order by expires desc)
      from (select jsonb_build_object('id',s.id,'name',t.name,'senderEmail',s.sender_email) as row_data,s.expires
        from docuscripter_private.template_shares s join public.ds_documents t on t.id=s.template_id
        where s.email=v_email and s.expires>now() and s.accepted_at is null and t.status='ready'
          and (s.claimed_by is null or s.claimed_by=v_user)
        order by s.expires desc limit 100) rows),'[]'::jsonb);
  end if;
  if p_action in ('list','invite','revoke') then
    select scope_id into v_scope from docuscripter_private.personal_workspaces where user_id=v_user;
    select * into v_template from public.ds_documents where id=p_template and tenant_id=v_scope and record_type='template' and status='ready' for update;
    if not found then raise exception 'Template not found' using errcode='P0002'; end if;
    if p_action='list' then
      return coalesce((select jsonb_agg(jsonb_build_object('id',id,'email',email,'expires',extract(epoch from expires)*1000) order by email)
        from docuscripter_private.template_shares where template_id=p_template and accepted_at is null and expires>now()),'[]'::jsonb);
    elsif p_action='revoke' then
      delete from docuscripter_private.template_shares where id=p_invite and template_id=p_template
        and accepted_at is null and claimed_by is null;
      if not found and exists(select 1 from docuscripter_private.template_shares where id=p_invite and template_id=p_template and accepted_at is null) then
        raise exception 'The recipient has started saving this template' using errcode='23514';
      end if;
      return null;
    end if;
    if p_email is null or p_email=v_email or length(p_email)>254 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
      raise exception 'Enter another user’s email address' using errcode='22023';
    end if;
    delete from docuscripter_private.template_shares where template_id=p_template and expires<=now();
    select * into v_share from docuscripter_private.template_shares
      where template_id=p_template and email=p_email and accepted_at is null;
    if not found then
      if (select count(*) from docuscripter_private.template_shares where template_id=p_template and accepted_at is null)>=50 then
        raise exception 'Too many pending invitations' using errcode='23514';
      end if;
      insert into docuscripter_private.template_shares(template_id,email,sender_email)
        values(p_template,p_email,v_email) returning * into v_share;
    end if;
    return jsonb_build_object('id',v_share.id,'email',v_share.email,'expires',extract(epoch from v_share.expires)*1000);
  end if;
  if p_action not in ('claim','finish') then raise exception 'Unknown invitation operation' using errcode='22023'; end if;
  v_scope := docuscripter_private.personal_workspace();
  select * into v_share from docuscripter_private.template_shares
    where id=p_invite and email=v_email and expires>now() and (claimed_by is null or claimed_by=v_user) for update;
  if not found then raise exception 'Template invitation unavailable' using errcode='P0002'; end if;
  select * into v_copy from public.ds_documents where id=p_invite and tenant_id=v_scope and status='ready';
  if v_copy.id is not null then
    update docuscripter_private.template_shares set accepted_at=coalesce(accepted_at,now()) where id=p_invite and claimed_by=v_user;
    return jsonb_build_object('id',v_copy.id,'name',v_copy.name,'fields',v_copy.fields,'ready',true);
  end if;
  if p_action='finish' or v_share.accepted_at is not null then raise exception 'Template copy unavailable' using errcode='P0002'; end if;
  select * into v_template from public.ds_documents where id=v_share.template_id and status='ready';
  if not found then raise exception 'Template invitation unavailable' using errcode='P0002'; end if;
  update docuscripter_private.template_shares set claimed_by=v_user where id=p_invite;
  return jsonb_build_object('id',v_share.id,'name',v_template.name,'fields',v_template.fields,'object_key',v_template.object_key,'sha256',v_template.sha256,'ready',false);
end $$;

create function public.ds_personal_workspace() returns uuid language sql security invoker set search_path='' as $$
  select docuscripter_private.personal_workspace()
$$;
create function public.ds_end_personal_session() returns void language sql security invoker set search_path='' as $$
  select docuscripter_private.end_personal_session()
$$;
create function public.ds_template_share(p_action text,p_template uuid default null,p_invite uuid default null,p_email text default null) returns jsonb
language sql security invoker set search_path='' as $$
  select docuscripter_private.template_share(p_action,p_template,p_invite,p_email)
$$;
revoke all on function docuscripter_private.personal_email(),docuscripter_private.personal_workspace(),docuscripter_private.end_personal_session(),
  docuscripter_private.can_copy_template(text),docuscripter_private.template_share(text,uuid,uuid,text),public.ds_personal_workspace(),
  public.ds_end_personal_session(),public.ds_template_share(text,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function docuscripter_private.personal_workspace(),docuscripter_private.end_personal_session(),docuscripter_private.can_copy_template(text),
  docuscripter_private.template_share(text,uuid,uuid,text),public.ds_personal_workspace(),public.ds_end_personal_session(),
  public.ds_template_share(text,uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
