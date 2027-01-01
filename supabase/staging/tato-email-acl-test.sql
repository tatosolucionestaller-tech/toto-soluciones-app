-- SOLO staging después de instalar la propuesta. No lee filas ni crea datos.
do $test$
declare r text; f text;
begin
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r,'private.tato_document_emails','SELECT')
      or has_table_privilege(r,'private.tato_document_emails','INSERT')
      or has_table_privilege(r,'private.tato_document_emails','UPDATE')
      or has_table_privilege(r,'private.tato_document_emails','DELETE') then
      raise exception 'FAIL table accessible to %', r;
    end if;
    foreach f in array array['public.tato_email_begin(uuid,text,uuid,uuid)','public.tato_email_finish(uuid,uuid,text,text,text)'] loop
      if has_function_privilege(r,f,'EXECUTE') then raise exception 'FAIL % execute %',r,f; end if;
    end loop;
  end loop;
  if not has_table_privilege('service_role','private.tato_document_emails','SELECT')
    or not has_table_privilege('service_role','private.tato_document_emails','INSERT')
    or not has_table_privilege('service_role','private.tato_document_emails','UPDATE') then
    raise exception 'FAIL service_role table permissions';
  end if;
  foreach f in array array['public.tato_email_begin(uuid,text,uuid,uuid)','public.tato_email_finish(uuid,uuid,text,text,text)'] loop
    if not has_function_privilege('service_role',f,'EXECUTE') then raise exception 'FAIL service_role execute %', f; end if;
  end loop;
  raise notice 'PASS: client roles denied; service_role permitted';
end $test$;
