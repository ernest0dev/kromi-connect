-- Delivery and each upload lifecycle RPC take the request row before upload rows.
create or replace function public.design_deliver_internal_request(p_pendiente_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare v_task public.pendientes_tienda%rowtype; v_actor uuid := (select auth.uid());
begin
  perform public.internal_require('design.internal.deliver');
  select t.* into v_task from public.pendientes_tienda t where t.id=p_pendiente_id for update;
  if not found or v_task.diseno_estatus is distinct from 'EN_DISENO' or v_task.diseno_iniciado_en is null or v_task.estatus='CANCELADO' or v_task.archivado_en is not null then
    raise exception 'La solicitud no está en diseño.' using errcode='22023';
  end if;
  if not exists(
    select 1 from public.pendiente_drive_uploads u
     where u.pendiente_id=p_pendiente_id and u.carpeta='ENTREGABLES' and u.status='COMPLETE'
       and u.drive_file_id is not null and u.created_at>v_task.diseno_iniciado_en and u.completed_at>v_task.diseno_iniciado_en
  ) then raise exception 'Carga un entregable válido del ciclo actual.' using errcode='22023'; end if;

  -- Lock all outstanding reservations in a deterministic order while the parent
  -- lock serializes activation, cancellation, and finalization.
  perform u.id from public.pendiente_drive_uploads u
   where u.pendiente_id=p_pendiente_id and u.carpeta='ENTREGABLES' and u.status in ('RESERVING','UPLOADING')
   order by u.id for update;
  update public.pendiente_drive_uploads u set status='CANCEL_PENDING'
   where u.pendiente_id=p_pendiente_id and u.carpeta='ENTREGABLES' and u.status in ('RESERVING','UPLOADING');

  update public.pendientes_tienda set diseno_estatus='ENTREGADO',diseno_entregado_en=pg_catalog.clock_timestamp(),modificado_por=v_actor where id=p_pendiente_id;
  insert into public.pendiente_tienda_historial(pendiente_id,tipo,anterior,nuevo,cambiado_por)
  values(p_pendiente_id,'DISENO',pg_catalog.jsonb_build_object('estatus','EN_DISENO'),pg_catalog.jsonb_build_object('estatus','ENTREGADO'),v_actor);
end;
$function$;

create or replace function public.begin_pendiente_brief_upload_cancellation(
  p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid,p_session_uri text
)
returns table(id uuid,status text,session_uri text)
language plpgsql security invoker set search_path = ''
as $function$
declare v_upload public.pendiente_drive_uploads%rowtype;
begin
  if not exists(select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code
    where p.user_id=p_actor_id and p.role_code='internal' and r.permission_code='internal.store-tasks.update') then
    raise exception 'No tienes autorización para cancelar el brief.' using errcode='42501';
  end if;
  if p_session_uri is null or p_session_uri !~ '^https://www\.googleapis\.com/upload/drive/' then
    raise exception 'La sesión de Drive no es válida.' using errcode='22023';
  end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id and t.creado_por=p_actor_id for update;
  if not found then return; end if;
  select u.* into v_upload from public.pendiente_drive_uploads u
   where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='BRIEF' for update;
  if not found then return; end if;

  if v_upload.status in ('RESERVING','UPLOADING','CANCEL_PENDING') then
    if v_upload.session_uri is not null and v_upload.session_uri is distinct from p_session_uri then
      id:=v_upload.id; status:=v_upload.status; session_uri:=v_upload.session_uri; return next; return;
    end if;
    update public.pendiente_drive_uploads u set status='CANCEL_PENDING',session_uri=coalesce(u.session_uri,p_session_uri)
     where u.id=p_upload_id returning u.id,u.status,u.session_uri into id,status,session_uri;
    return next; return;
  end if;
  id:=v_upload.id; status:=v_upload.status; session_uri:=v_upload.session_uri; return next;
end;
$function$;

create or replace function public.complete_pendiente_brief_upload_cancellation(p_upload_id uuid,p_pendiente_id uuid,p_actor_id uuid)
returns setof uuid language plpgsql security invoker set search_path = ''
as $function$
begin
  if not exists(select 1 from public.profiles p join public.role_permissions r on r.role_code=p.role_code
    where p.user_id=p_actor_id and p.role_code='internal' and r.permission_code='internal.store-tasks.update') then
    raise exception 'No tienes autorización para cancelar el brief.' using errcode='42501';
  end if;
  perform t.id from public.pendientes_tienda t where t.id=p_pendiente_id and t.creado_por=p_actor_id for update;
  if not found then return; end if;
  return query update public.pendiente_drive_uploads u set status='CANCELLED',session_uri=null,cancellation_resolution='DRIVE_REVOKED'
   where u.id=p_upload_id and u.pendiente_id=p_pendiente_id and u.actor_id=p_actor_id and u.carpeta='BRIEF'
     and u.status='CANCEL_PENDING' and u.session_uri is not null returning u.id;
end;
$function$;

revoke all on function public.begin_pendiente_brief_upload_cancellation(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.begin_pendiente_brief_upload_cancellation(uuid,uuid,uuid,text) to service_role;
revoke all on function public.complete_pendiente_brief_upload_cancellation(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.complete_pendiente_brief_upload_cancellation(uuid,uuid,uuid) to service_role;
