-- Serialize Internal deliverable uploads against request transitions.
-- Callers must authorize the actor from the server session before service_role.

create or replace function public.activate_pendiente_deliverable_upload(
  p_upload_id uuid,
  p_pendiente_id uuid,
  p_actor_id uuid,
  p_session_uri text
)
returns table (id uuid, status text, expires_at timestamptz)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_task public.pendientes_tienda%rowtype;
  v_upload public.pendiente_drive_uploads%rowtype;
begin
  if p_session_uri is null or pg_catalog.btrim(p_session_uri) = '' then
    raise exception 'La sesión de Drive no es válida.' using errcode = '22023';
  end if;
  if not exists (
    select 1
      from public.profiles as profile
      join public.role_permissions as grant_row on grant_row.role_code = profile.role_code
     where profile.user_id = p_actor_id
       and profile.role_code = 'design'
       and grant_row.permission_code = 'design.internal.upload'
  ) then
    raise exception 'No tienes autorización para cargar entregables.' using errcode = '42501';
  end if;

  select task.* into v_task
    from public.pendientes_tienda as task
   where task.id = p_pendiente_id
   for update;
  if not found then return; end if;

  select upload.* into v_upload
    from public.pendiente_drive_uploads as upload
   where upload.id = p_upload_id
     and upload.pendiente_id = p_pendiente_id
     and upload.actor_id = p_actor_id
     and upload.carpeta = 'ENTREGABLES'
   for update;
  if not found or v_upload.status <> 'RESERVING' then return; end if;

  if v_task.diseno_estatus = 'EN_DISENO'
     and v_task.diseno_iniciado_en is not null
     and v_task.estatus <> 'CANCELADO'
     and v_task.archivado_en is null
     and v_upload.expires_at > pg_catalog.clock_timestamp() then
    update public.pendiente_drive_uploads as upload
       set session_uri = p_session_uri, status = 'UPLOADING'
     where upload.id = p_upload_id
     returning upload.id, upload.status, upload.expires_at into id, status, expires_at;
  else
    -- The Drive session already exists, so persist it while making the upload
    -- unfinalizable. The caller revokes it outside this transaction.
    update public.pendiente_drive_uploads as upload
       set session_uri = p_session_uri, status = 'CANCEL_PENDING'
     where upload.id = p_upload_id
     returning upload.id, upload.status, upload.expires_at into id, status, expires_at;
  end if;
  return next;
end;
$function$;

create or replace function public.begin_pendiente_deliverable_upload_cancellation(
  p_upload_id uuid,
  p_pendiente_id uuid,
  p_actor_id uuid,
  p_session_uri text default null
)
returns table (id uuid, status text, session_uri text)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_upload public.pendiente_drive_uploads%rowtype;
begin
  if not exists (
    select 1
      from public.profiles as profile
      join public.role_permissions as grant_row on grant_row.role_code = profile.role_code
     where profile.user_id = p_actor_id
       and profile.role_code = 'design'
       and grant_row.permission_code = 'design.internal.upload'
  ) then
    raise exception 'No tienes autorización para cancelar entregables.' using errcode = '42501';
  end if;

  perform task.id
    from public.pendientes_tienda as task
   where task.id = p_pendiente_id
   for update;
  if not found then return; end if;

  select upload.* into v_upload
    from public.pendiente_drive_uploads as upload
   where upload.id = p_upload_id
     and upload.pendiente_id = p_pendiente_id
     and upload.actor_id = p_actor_id
     and upload.carpeta = 'ENTREGABLES'
   for update;
  if not found then return; end if;

  if v_upload.status = 'RESERVING' and v_upload.session_uri is null then
    update public.pendiente_drive_uploads as upload
       set status = 'CANCEL_PENDING', session_uri = p_session_uri
     where upload.id = p_upload_id
     returning upload.id, upload.status, upload.session_uri into id, status, session_uri;
    return next;
    return;
  end if;

  if v_upload.status = 'UPLOADING' then
    update public.pendiente_drive_uploads as upload
       set status = 'CANCEL_PENDING'
     where upload.id = p_upload_id
     returning upload.id, upload.status, upload.session_uri into id, status, session_uri;
    return next;
    return;
  end if;

  if v_upload.status = 'CANCEL_PENDING' then
    if v_upload.session_uri is null and p_session_uri is not null then
      update public.pendiente_drive_uploads as upload
         set session_uri = p_session_uri
       where upload.id = p_upload_id
       returning upload.id, upload.status, upload.session_uri into id, status, session_uri;
      return next;
      return;
    end if;
    id := v_upload.id;
    status := v_upload.status;
    session_uri := v_upload.session_uri;
    return next;
    return;
  end if;

  if v_upload.status = 'CANCELLED' then
    id := v_upload.id;
    status := v_upload.status;
    session_uri := null;
    return next;
  end if;
end;
$function$;

create or replace function public.complete_pendiente_deliverable_upload_cancellation(
  p_upload_id uuid,
  p_pendiente_id uuid,
  p_actor_id uuid
)
returns setof uuid
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if not exists (
    select 1
      from public.profiles as profile
      join public.role_permissions as grant_row on grant_row.role_code = profile.role_code
     where profile.user_id = p_actor_id
       and profile.role_code = 'design'
       and grant_row.permission_code = 'design.internal.upload'
  ) then
    raise exception 'No tienes autorización para cancelar entregables.' using errcode = '42501';
  end if;

  perform task.id
    from public.pendientes_tienda as task
   where task.id = p_pendiente_id
   for update;
  if not found then return; end if;

  return query
  update public.pendiente_drive_uploads as upload
     set status = 'CANCELLED', session_uri = null
   where upload.id = p_upload_id
     and upload.pendiente_id = p_pendiente_id
     and upload.actor_id = p_actor_id
     and upload.carpeta = 'ENTREGABLES'
     and upload.status = 'CANCEL_PENDING'
  returning upload.id;
end;
$function$;

create or replace function public.finalize_pendiente_deliverable_upload(
  p_upload_id uuid,
  p_pendiente_id uuid,
  p_actor_id uuid,
  p_drive_file_id text
)
returns setof uuid
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_task public.pendientes_tienda%rowtype;
begin
  if p_drive_file_id is null or pg_catalog.btrim(p_drive_file_id) = '' then
    raise exception 'El identificador del archivo de Drive no es válido.' using errcode = '22023';
  end if;
  if not exists (
    select 1
      from public.profiles as profile
      join public.role_permissions as grant_row on grant_row.role_code = profile.role_code
     where profile.user_id = p_actor_id
       and profile.role_code = 'design'
       and grant_row.permission_code = 'design.internal.upload'
  ) then
    raise exception 'No tienes autorización para cargar entregables.' using errcode = '42501';
  end if;

  -- Match reservation and delivery: always lock the parent request first.
  select task.* into v_task
    from public.pendientes_tienda as task
   where task.id = p_pendiente_id
   for update;
  if not found
     or v_task.diseno_estatus is distinct from 'EN_DISENO'
     or v_task.diseno_iniciado_en is null
     or v_task.estatus = 'CANCELADO'
     or v_task.archivado_en is not null then
    return;
  end if;

  return query
  update public.pendiente_drive_uploads as upload
     set status = 'COMPLETE',
         drive_file_id = p_drive_file_id,
         completed_at = pg_catalog.clock_timestamp(),
         session_uri = null
   where upload.id = p_upload_id
     and upload.pendiente_id = p_pendiente_id
     and upload.actor_id = p_actor_id
     and upload.carpeta = 'ENTREGABLES'
     and upload.status = 'UPLOADING'
     and upload.expires_at > pg_catalog.clock_timestamp()
  returning upload.id;
end;
$function$;

create or replace function public.design_deliver_internal_request(p_pendiente_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_task public.pendientes_tienda%rowtype;
  v_actor uuid := (select auth.uid());
begin
  perform public.internal_require('design.internal.deliver');

  -- This lock serializes delivery with reservation, cancellation, activation,
  -- and finalization of Internal deliverables.
  select task.* into v_task
    from public.pendientes_tienda as task
   where task.id = p_pendiente_id
   for update;
  if not found
     or v_task.diseno_estatus is distinct from 'EN_DISENO'
     or v_task.diseno_iniciado_en is null
     or v_task.estatus = 'CANCELADO'
     or v_task.archivado_en is not null then
    raise exception 'La solicitud no está en diseño.' using errcode = '22023';
  end if;
  if not exists (
    select 1
      from public.pendiente_drive_uploads as upload
     where upload.pendiente_id = p_pendiente_id
       and upload.carpeta = 'ENTREGABLES'
       and upload.status = 'COMPLETE'
       and upload.drive_file_id is not null
       and upload.completed_at > v_task.diseno_iniciado_en
  ) then
    raise exception 'Carga al menos un entregable nuevo después de tomar la solicitud.' using errcode = '22023';
  end if;

  update public.pendientes_tienda
     set diseno_estatus = 'ENTREGADO',
         diseno_entregado_en = pg_catalog.clock_timestamp(),
         modificado_por = v_actor
   where id = p_pendiente_id;
  insert into public.pendiente_tienda_historial(pendiente_id, tipo, anterior, nuevo, cambiado_por)
  values (
    p_pendiente_id, 'DISENO',
    pg_catalog.jsonb_build_object('estatus', 'EN_DISENO'),
    pg_catalog.jsonb_build_object('estatus', 'ENTREGADO'),
    v_actor
  );
end;
$function$;

revoke all on function public.activate_pendiente_deliverable_upload(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.activate_pendiente_deliverable_upload(uuid, uuid, uuid, text) to service_role;

revoke all on function public.begin_pendiente_deliverable_upload_cancellation(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.begin_pendiente_deliverable_upload_cancellation(uuid, uuid, uuid, text) to service_role;

revoke all on function public.complete_pendiente_deliverable_upload_cancellation(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_pendiente_deliverable_upload_cancellation(uuid, uuid, uuid) to service_role;

revoke all on function public.finalize_pendiente_deliverable_upload(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.finalize_pendiente_deliverable_upload(uuid, uuid, uuid, text) to service_role;
