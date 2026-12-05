-- Atomic state transitions for requester-side Internal brief uploads.
create or replace function public.activate_pendiente_brief_upload(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid,p_session_uri text)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
begin
  if p_session_uri is null or pg_catalog.btrim(p_session_uri)='' then raise exception 'La sesión de Drive no es válida.' using errcode='22023'; end if;
  if not exists(select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='internal' and r.permission_code='internal.store-tasks.update') then raise exception 'No tienes autorización para cargar archivos.' using errcode='42501'; end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id and t.creado_por=p_actor_id for update;
  if not found then return; end if;
  return query update public.pendiente_drive_uploads u set status='UPLOADING',session_uri=p_session_uri
    where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='BRIEF'
      and u.status='RESERVING' and u.expires_at>pg_catalog.clock_timestamp()
    returning u.id;
end;
$function$;

create or replace function public.finalize_pendiente_brief_upload(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid,p_drive_file_id text,p_drive_created_at timestamptz)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
begin
  if p_drive_file_id is null or pg_catalog.btrim(p_drive_file_id)='' or p_drive_created_at is null then raise exception 'La evidencia del archivo de Drive no es válida.' using errcode='22023'; end if;
  if not exists(select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='internal' and r.permission_code='internal.store-tasks.update') then raise exception 'No tienes autorización para confirmar el brief.' using errcode='42501'; end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id and t.creado_por=p_actor_id for update;
  if not found then return; end if;
  return query update public.pendiente_drive_uploads u set status='COMPLETE',drive_file_id=p_drive_file_id,completed_at=pg_catalog.clock_timestamp(),session_uri=null
    where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='BRIEF'
      and u.status='UPLOADING' and u.session_uri is not null and u.expires_at>pg_catalog.clock_timestamp()
      and p_drive_created_at>=u.created_at and p_drive_created_at<=pg_catalog.clock_timestamp()
    returning u.id;
end;
$function$;

revoke all on function public.activate_pendiente_brief_upload(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.activate_pendiente_brief_upload(uuid,uuid,uuid,text) to service_role;
revoke all on function public.finalize_pendiente_brief_upload(uuid,uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.finalize_pendiente_brief_upload(uuid,uuid,uuid,text,timestamptz) to service_role;
