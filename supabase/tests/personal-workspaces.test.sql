-- Run only in the disposable PostgreSQL test database.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  recipient_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  owner_session uuid := gen_random_uuid();
  template_id uuid := gen_random_uuid();
  scope_id uuid;
  recipient_scope uuid;
  invitation uuid;
  template_key text;
  result jsonb;
begin
  insert into auth.users(id,email,email_confirmed_at) values
    (owner_id,'document-owner@test.invalid',now()),
    (recipient_id,'document-recipient@test.invalid',now()),
    (other_id,'other-account@test.invalid',now());
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'session_id',owner_session)::text,true);
  scope_id := public.ds_personal_workspace();
  if scope_id <> public.ds_personal_workspace() then raise exception 'Workspace creation must be idempotent'; end if;
  result := public.ds_document_command(scope_id,'reserve_template',jsonb_build_object(
    'id',template_id,'name','Invoice','kind','DOCX','source','Invoice','fields','[]'::jsonb));
  template_key := result->>'object_key';
  insert into storage.objects(bucket_id,name,metadata) values('ds-documents',template_key,'{"size":100}');
  perform public.ds_document_command(scope_id,'complete',jsonb_build_object('id',template_id,'size',100,'sha256',repeat('a',64)));
  result := public.ds_template_share('invite',template_id,null,'document-recipient@test.invalid');
  invitation := (result->>'id')::uuid;
  if public.ds_template_share('invite',template_id,null,'document-recipient@test.invalid')->>'id' <> invitation::text then
    raise exception 'Creating the same invitation should be idempotent';
  end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_id)::text,true);
  if public.ds_template_share('inbox') <> '[]'::jsonb or exists(select 1 from public.ds_documents where id=template_id) then
    raise exception 'Another account can see private data';
  end if;
  begin
    perform public.ds_template_share('claim',null,invitation);
    raise exception 'An unrelated account claimed the share';
  exception when no_data_found then null;
  end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',recipient_id)::text,true);
  if public.ds_template_share('inbox')->0->>'id' <> invitation::text then raise exception 'Recipient cannot see invitation'; end if;
  if exists(select 1 from storage.objects where name=template_key) then raise exception 'Source is available before a claim'; end if;
  result := public.ds_template_share('claim',null,invitation);
  if result->>'object_key' <> template_key or not exists(select 1 from storage.objects where name=template_key) then
    raise exception 'Recipient cannot retrieve the claimed template';
  end if;
  recipient_scope := public.ds_personal_workspace();
  result := public.ds_document_command(recipient_scope,'reserve_template',jsonb_build_object(
    'id',invitation,'name','Invoice','kind','DOCX','source','Invoice','fields','[]'::jsonb));
  insert into storage.objects(bucket_id,name,metadata) values('ds-documents',result->>'object_key','{"size":100}');
  perform public.ds_document_command(recipient_scope,'complete',jsonb_build_object('id',invitation,'size',100,'sha256',repeat('a',64)));
  result := public.ds_template_share('finish',null,invitation);
  if result->>'id' <> invitation::text or exists(select 1 from storage.objects where name=template_key) then
    raise exception 'Acceptance must create a private copy and close source access';
  end if;
  if public.ds_template_share('claim',null,invitation)->>'id' <> invitation::text then raise exception 'Acceptance must be retryable'; end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'session_id',owner_session)::text,true);
  if exists(select 1 from public.ds_documents where id=invitation) then raise exception 'Owner can see the recipient copy'; end if;
  perform public.ds_end_personal_session();
  if exists(select 1 from public.ds_documents where id=template_id) then raise exception 'Signed-out token retains storage access'; end if;
  begin
    perform public.ds_personal_workspace();
    raise exception 'Signed-out token can still open a workspace';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
