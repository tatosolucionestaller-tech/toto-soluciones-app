-- CANDIDATO DE MIGRACIÓN, NO APLICADO. Revisar y probar en staging antes de desplegar.
-- private queda fuera de Data API. Solo service_role puede llamar RPC y leer/escribir bitácora.
begin;
revoke all on table private.tato_document_emails from public, anon, authenticated;
grant usage on schema private to service_role;
grant select, insert, update on table private.tato_document_emails to service_role;

create or replace function public.tato_email_begin(
  p_request uuid, p_doc_type text, p_staff uuid, p_key uuid
) returns jsonb
language plpgsql security invoker set search_path to ''
as $$
declare
  v_email text;
  v_state text;
  v_existing_request uuid;
  v_existing_type text;
  v_n integer;
  v_latest timestamptz;
begin
  if current_user <> 'service_role' then raise insufficient_privilege; end if;
  if p_request is null or p_staff is null or p_key is null or
     p_doc_type not in ('prediagnostico','presupuesto','recepcion','entrega') or p_doc_type is null then
    return jsonb_build_object('status','invalid');
  end if;
  if not exists(select 1 from public.staff_profiles where user_id=p_staff and active and role in ('admin','manager','reception')) then
    return jsonb_build_object('status','forbidden');
  end if;
  select trim(customer_email) into v_email from public.service_requests where id=p_request;
  if v_email is null or length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('status','invalid_email');
  end if;
  if p_doc_type='presupuesto' and not exists(
    select 1 from public.intake_workflow where request_id=p_request and quote_status <> 'draft'
  ) then return jsonb_build_object('status','quote_required'); end if;
  if p_doc_type='entrega' and not exists(
    select 1 from public.intake_workflow where request_id=p_request and quote_status='approved'
  ) then return jsonb_build_object('status','quote_required'); end if;
  -- Serialize request reservation, rate limit and idempotency.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request::text,0));
  select state,request_id,doc_type into v_state,v_existing_request,v_existing_type
    from private.tato_document_emails where idempotency_key=p_key;
  if found then
    if v_existing_request<>p_request or v_existing_type<>p_doc_type then
      return jsonb_build_object('status','conflict');
    end if;
    return jsonb_build_object('status',v_state);
  end if;
  -- A different browser attempt cannot bypass an unresolved delivery of this document type.
  -- Do not expire pending rows automatically: check the provider before retrying.
  if exists(select 1 from private.tato_document_emails
            where request_id=p_request and doc_type=p_doc_type and state='pending') then
    return jsonb_build_object('status','pending');
  end if;
  select count(*)::integer,max(created_at) into v_n,v_latest from private.tato_document_emails
    where request_id=p_request and created_at>=now()-interval '24 hours';
  if v_n>=6 then return jsonb_build_object('status','daily_limit'); end if;
  if v_latest is not null and now()-v_latest<interval '2 minutes' then
    return jsonb_build_object('status','cooldown');
  end if;
  insert into private.tato_document_emails(request_id,doc_type,staff_user_id,to_email,idempotency_key,state)
    values(p_request,p_doc_type,p_staff,v_email,p_key,'pending')
    on conflict(idempotency_key) do nothing;
  if not found then return jsonb_build_object('status','conflict'); end if;
  return jsonb_build_object('status','reserved','email',v_email);
end;
$$;

create or replace function public.tato_email_finish(
  p_request uuid, p_key uuid, p_state text, p_provider_id text default null, p_error_code text default null
) returns boolean
language plpgsql security invoker set search_path to ''
as $$
begin
  if current_user <> 'service_role' then raise insufficient_privilege; end if;
  if p_state='submitted' and nullif(trim(p_provider_id),'') is null then return false; end if;
  if p_state='failed' and p_provider_id is not null then return false; end if;
  if p_state not in ('submitted','failed') or p_state is null then return false; end if;
  update private.tato_document_emails
    set state=p_state,provider_id=case when p_state='submitted' then left(p_provider_id,120) else null end,
        error_code=case when p_state='failed' then left(coalesce(p_error_code,'provider_error'),70) else null end,
        updated_at=now()
    where request_id=p_request and idempotency_key=p_key and state='pending';
  return found;
end;
$$;

revoke all on function public.tato_email_begin(uuid,text,uuid,uuid) from public, anon, authenticated;
revoke all on function public.tato_email_finish(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.tato_email_begin(uuid,text,uuid,uuid) to service_role;
grant execute on function public.tato_email_finish(uuid,uuid,text,text,text) to service_role;
commit;
