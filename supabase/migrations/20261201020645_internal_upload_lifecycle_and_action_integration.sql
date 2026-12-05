-- Bind reservations to the active Design cycle and make cancellation resolution
-- explicit. All lifecycle RPCs lock the parent request before its upload rows.

alter table public.pendiente_drive_uploads
  add column cancellation_resolution text;

alter table public.pendiente_drive_uploads
  add constraint pendiente_drive_uploads_cancellation_resolution_check
  check (cancellation_resolution is null or cancellation_resolution in ('DRIVE_REVOKED', 'SESSION_NEVER_CREATED'));

create or replace function public.activate_pendiente_deliverable_upload(
  p_upload_id uuid, p_pendiente_id uuid, p_actor_id uuid, p_session_uri text
)
returns table (id uuid, status text, expires_at timestamptz)
language plpgsql security invoker set search_path = ''
as $function$
declare v_task public.pendientes_tienda%rowtype; v_upload public.pendiente_drive_uploads%rowtype;
begin
  if p_session_uri is null or pg_catalog.btrim(p_session_uri) = '' then raise exception 'La sesión de Drive no es válida.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='design' and r.permission_code='design.internal.upload') then
    raise exception 'No tienes autorización para cargar entregables.' using errcode='42501';
  end if;
  select t.* into v_task from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found then return; end if;
  select u.* into v_upload from public.pendiente_drive_uploads u where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='ENTREGABLES' for update;
  if not found then return; end if;
  if v_upload.status='CANCEL_PENDING' and v_upload.session_uri is null then
    update public.pendiente_drive_uploads u set session_uri=p_session_uri where u.id=p_upload_id
      returning u.id,u.status,u.expires_at into id,status,expires_at;
    return next; return;
  end if;
  if v_upload.status <> 'RESERVING' then return; end if;
  if v_task.diseno_estatus='EN_DISENO' and v_task.diseno_iniciado_en is not null
     and v_task.estatus <> 'CANCELADO' and v_task.archivado_en is null
     and v_upload.created_at > v_task.diseno_iniciado_en
     and v_upload.expires_at > pg_catalog.clock_timestamp() then
    update public.pendiente_drive_uploads u set session_uri=p_session_uri,status='UPLOADING' where u.id=p_upload_id returning u.id,u.status,u.expires_at into id,status,expires_at;
  else
    update public.pendiente_drive_uploads u set session_uri=p_session_uri,status='CANCEL_PENDING' where u.id=p_upload_id returning u.id,u.status,u.expires_at into id,status,expires_at;
  end if;
  return next;
end;
$function$;

create or replace function public.complete_pendiente_deliverable_upload_cancellation(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
begin
  if not exists (select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='design' and r.permission_code='design.internal.upload') then raise exception 'No tienes autorización para cancelar entregables.' using errcode='42501'; end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found then return; end if;
  return query update public.pendiente_drive_uploads u set status='CANCELLED',session_uri=null,cancellation_resolution='DRIVE_REVOKED'
    where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='ENTREGABLES'
      and u.status='CANCEL_PENDING' and u.session_uri is not null returning u.id;
end;
$function$;

-- Only the authenticated server adapter calls this after a pre-request error or
-- a definitive Drive 4xx response. Ambiguous network/5xx outcomes stay pending.
create or replace function public.resolve_pendiente_deliverable_session_not_created(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
begin
  if not exists (select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='design' and r.permission_code='design.internal.upload') then raise exception 'No tienes autorización para resolver la carga.' using errcode='42501'; end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found then return; end if;
  return query update public.pendiente_drive_uploads u set status='CANCELLED',cancellation_resolution='SESSION_NEVER_CREATED'
    where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='ENTREGABLES'
      and u.status='CANCEL_PENDING' and u.session_uri is null returning u.id;
end;
$function$;

drop function public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text);
create function public.finalize_pendiente_deliverable_upload(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid,p_drive_file_id text,p_drive_created_at timestamptz)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
declare v_task public.pendientes_tienda%rowtype;
begin
  if p_drive_file_id is null or pg_catalog.btrim(p_drive_file_id)='' or p_drive_created_at is null then raise exception 'La evidencia del archivo de Drive no es válida.' using errcode='22023'; end if;
  if not exists (select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='design' and r.permission_code='design.internal.upload') then raise exception 'No tienes autorización para cargar entregables.' using errcode='42501'; end if;
  select t.* into v_task from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found or v_task.diseno_estatus is distinct from 'EN_DISENO' or v_task.diseno_iniciado_en is null or v_task.estatus='CANCELADO' or v_task.archivado_en is not null or p_drive_created_at <= v_task.diseno_iniciado_en or p_drive_created_at > pg_catalog.clock_timestamp() then return; end if;
  return query update public.pendiente_drive_uploads u set status='COMPLETE',drive_file_id=p_drive_file_id,completed_at=pg_catalog.clock_timestamp(),session_uri=null
    where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='ENTREGABLES' and u.status='UPLOADING'
      and u.created_at > v_task.diseno_iniciado_en and u.expires_at > pg_catalog.clock_timestamp() returning u.id;
end;
$function$;

create or replace function public.reserve_pendiente_deliverable_upload(p_actor_id uuid,p_pendiente_id uuid,p_file_name text,p_mime_type text,p_file_size bigint)
returns uuid language plpgsql security definer set search_path = ''
as $function$
declare v_task public.pendientes_tienda%rowtype; v_id uuid;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'Solo el servidor puede reservar cargas.' using errcode='42501'; end if;
  if not exists(select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code where p.user_id=p_actor_id and p.role_code='design' and r.permission_code='design.internal.upload') then raise exception 'No tienes autorización para cargar entregables.' using errcode='42501'; end if;
  select t.* into v_task from public.pendientes_tienda t where t.id=p_pendiente_id and t.diseno_estatus='EN_DISENO' for update;
  if not found or v_task.diseno_iniciado_en is null or v_task.estatus='CANCELADO' or v_task.archivado_en is not null then raise exception 'La solicitud no admite entregables.' using errcode='22023'; end if;
  if p_file_name !~* '\.(pdf|jpg|jpeg|png|webp|mp4)$' or p_file_size<=0 or p_file_size>524288000 then raise exception 'El archivo no es válido.' using errcode='22023'; end if;
  if (select count(*) from public.pendiente_drive_uploads u where u.pendiente_id=p_pendiente_id and u.carpeta='ENTREGABLES' and u.status in ('RESERVING','UPLOADING','COMPLETE','CANCEL_PENDING') and u.expires_at>pg_catalog.clock_timestamp())>=20 then raise exception 'Entregables admite hasta 20 archivos.' using errcode='22023'; end if;
  insert into public.pendiente_drive_uploads(pendiente_id,actor_id,carpeta,file_name,mime_type,file_size,created_at)
  values(p_pendiente_id,p_actor_id,'ENTREGABLES',p_file_name,p_mime_type,p_file_size,pg_catalog.clock_timestamp()) returning id into v_id;
  return v_id;
end;
$function$;

create or replace function public.design_deliver_internal_request(p_pendiente_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare v_task public.pendientes_tienda%rowtype; v_actor uuid := (select auth.uid());
begin
  perform public.internal_require('design.internal.deliver');
  select t.* into v_task from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found or v_task.diseno_estatus is distinct from 'EN_DISENO' or v_task.diseno_iniciado_en is null or v_task.estatus='CANCELADO' or v_task.archivado_en is not null then raise exception 'La solicitud no está en diseño.' using errcode='22023'; end if;
  if not exists(select 1 from public.pendiente_drive_uploads u where u.pendiente_id=p_pendiente_id and u.carpeta='ENTREGABLES' and u.status='COMPLETE' and u.drive_file_id is not null and u.created_at>v_task.diseno_iniciado_en and u.completed_at>v_task.diseno_iniciado_en) then raise exception 'Carga un entregable válido del ciclo actual.' using errcode='22023'; end if;
  update public.pendientes_tienda set diseno_estatus='ENTREGADO',diseno_entregado_en=pg_catalog.clock_timestamp(),modificado_por=v_actor where id=p_pendiente_id;
  insert into public.pendiente_tienda_historial(pendiente_id,tipo,anterior,nuevo,cambiado_por) values(p_pendiente_id,'DISENO',pg_catalog.jsonb_build_object('estatus','EN_DISENO'),pg_catalog.jsonb_build_object('estatus','ENTREGADO'),v_actor);
end;
$function$;

revoke all on function public.activate_pendiente_deliverable_upload(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.activate_pendiente_deliverable_upload(uuid,uuid,uuid,text) to service_role;
revoke all on function public.complete_pendiente_deliverable_upload_cancellation(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.complete_pendiente_deliverable_upload_cancellation(uuid,uuid,uuid) to service_role;
revoke all on function public.resolve_pendiente_deliverable_session_not_created(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.resolve_pendiente_deliverable_session_not_created(uuid,uuid,uuid) to service_role;
revoke all on function public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamptz) to service_role;
revoke all on function public.reserve_pendiente_deliverable_upload(uuid,uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.reserve_pendiente_deliverable_upload(uuid,uuid,text,text,bigint) to service_role;
