create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;
begin;
set local search_path = extensions, public;

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('f5240000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'f524-design@local.invalid', '', now(), now()),
  ('f5240000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'f524-other@local.invalid', '', now(), now());

insert into public.profiles (user_id, full_name, role_code)
values
  ('f5240000-0000-4000-8000-000000000001', 'F5.2.3 Designer', 'design'),
  ('f5240000-0000-4000-8000-000000000002', 'F5.2.3 Other Designer', 'design');

insert into public.app_permissions (code, description)
values
  ('design.internal.upload', 'Local-only F5.2.3 SQL test permission'),
  ('design.internal.deliver', 'Local-only F5.2.3 SQL test permission')
on conflict (code) do nothing;

insert into public.role_permissions (role_code, permission_code)
values ('design', 'design.internal.upload'), ('design', 'design.internal.deliver')
on conflict do nothing;

insert into public.inventario_sedes (id, codigo, nombre)
values ('f5240000-0000-4000-8000-000000000010', 'F524', 'F5.2.3 Test Store');

insert into public.pendientes_tienda (
  id, sede_id, tipo, titulo, estatus, creado_por, requiere_diseno, instrucciones_diseno,
  fecha_entrega_diseno, diseno_estatus, diseno_iniciado_en, archivado_en
)
values
  ('f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'Active request', 'EN_PROCESO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'EN_DISENO', clock_timestamp() - interval '1 hour', null),
  ('f5240000-0000-4000-8000-000000000102', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'Other request', 'EN_PROCESO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'EN_DISENO', clock_timestamp() - interval '1 hour', null),
  ('f5240000-0000-4000-8000-000000000103', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'Not in design', 'EN_PROCESO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'SOLICITADO', null, null),
  ('f5240000-0000-4000-8000-000000000104', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'No start time', 'EN_PROCESO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'EN_DISENO', null, null),
  ('f5240000-0000-4000-8000-000000000105', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'Cancelled request', 'CANCELADO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'EN_DISENO', clock_timestamp() - interval '1 hour', null),
  ('f5240000-0000-4000-8000-000000000106', 'f5240000-0000-4000-8000-000000000010', 'IMPRESION', 'Archived request', 'ENTREGADO', 'f5240000-0000-4000-8000-000000000001', true, 'Brief', current_date + 3, 'EN_DISENO', clock_timestamp() - interval '1 hour', clock_timestamp());

insert into public.pendiente_drive_uploads (
  id, pendiente_id, actor_id, carpeta, file_name, mime_type, file_size, session_uri, status, expires_at
)
values
  ('f5240000-0000-4000-8000-000000000201', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'valid.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-valid', 'UPLOADING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000202', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'BRIEF', 'brief.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-brief', 'UPLOADING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000203', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'expired.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-expired', 'UPLOADING', clock_timestamp() - interval '1 second'),
  ('f5240000-0000-4000-8000-000000000204', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'cancelled.pdf', 'application/pdf', 12, null, 'CANCELLED', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000205', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'pending.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-pending', 'CANCEL_PENDING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000206', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000002', 'ENTREGABLES', 'other-actor.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-other', 'UPLOADING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000207', 'f5240000-0000-4000-8000-000000000102', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'other-task.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-other-task', 'UPLOADING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000208', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'complete.pdf', 'application/pdf', 12, null, 'COMPLETE', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000209', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'reserving.pdf', 'application/pdf', 12, null, 'RESERVING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000210', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'delivery.pdf', 'application/pdf', 12, 'https://www.googleapis.com/upload/drive/f524-delivery', 'UPLOADING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000211', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'late-session.pdf', 'application/pdf', 12, null, 'RESERVING', clock_timestamp() + interval '1 day'),
  ('f5240000-0000-4000-8000-000000000212', 'f5240000-0000-4000-8000-000000000101', 'f5240000-0000-4000-8000-000000000001', 'ENTREGABLES', 'old-cycle.pdf', 'application/pdf', 12, null, 'UPLOADING', clock_timestamp() + interval '1 day');

update public.pendiente_drive_uploads set created_at=clock_timestamp()-interval '2 hours' where id='f5240000-0000-4000-8000-000000000212';

select no_plan();

select has_function('public', 'finalize_pendiente_deliverable_upload', array['uuid','uuid','uuid','text','timestamp with time zone'], 'atomic finalizer signature exists');
select has_function('public', 'activate_pendiente_deliverable_upload', array['uuid','uuid','uuid','text'], 'atomic reservation activation signature exists');
select has_function('public', 'begin_pendiente_deliverable_upload_cancellation', array['uuid','uuid','uuid','text'], 'cancellation begin signature exists');
select has_function('public', 'complete_pendiente_deliverable_upload_cancellation', array['uuid','uuid','uuid'], 'cancellation completion signature exists');

select ok(
  (select procedure.prorettype = 'uuid'::regtype and procedure.proretset and not procedure.prosecdef
          and language.lanname = 'plpgsql' and coalesce(procedure.proconfig, array[]::text[]) @> array['search_path=""']
     from pg_proc as procedure join pg_language as language on language.oid = procedure.prolang
    where procedure.oid = 'public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)'::regprocedure)
  and (select lower(pg_get_functiondef('public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)'::regprocedure)) like '%for update%'
          and strpos(lower(pg_get_functiondef('public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)'::regprocedure)), 'for update')
              < strpos(lower(pg_get_functiondef('public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)'::regprocedure)), 'update public.pendiente_drive_uploads')),
  'finalizer is invoker, has empty search_path, and locks task before upload'
);

select throws_ok(
  $$select * from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001',' ',clock_timestamp())$$,
  22023
);
select throws_ok(
  $$select * from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001',null,clock_timestamp())$$,
  22023
);

select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000002','drive-valid',clock_timestamp())), 0, 'wrong actor cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000102','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'wrong task cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000202','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'Brief category cannot finalize as deliverable');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000203','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'expired reservation cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000204','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'cancelled reservation cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000205','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'CANCEL_PENDING reservation cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000208','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'complete reservation cannot be finalized twice');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000209','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'RESERVING reservation cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000212','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-old-cycle',clock_timestamp())), 0, 'reservation created before the current cycle cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000103','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'request outside EN_DISENO cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000104','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'request without cycle start cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000105','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'operationally cancelled request cannot finalize');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000106','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp())), 0, 'archived request cannot finalize');

select is((select finalized.id from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-valid',clock_timestamp()) as finalized(id)), 'f5240000-0000-4000-8000-000000000201'::uuid, 'eligible upload finalization returns the upload ID');
select ok(
  (select status = 'COMPLETE' and drive_file_id = 'drive-valid' and completed_at is not null and session_uri is null from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000201')
  and (select count(*) = 0 from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000201','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-again',clock_timestamp())),
  'finalization persists completion metadata and is one-shot'
);

select is((select pending.status from public.begin_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as pending(id,status,session_uri)), 'CANCEL_PENDING', 'cancellation begins by persisting CANCEL_PENDING');
select is((select pending.session_uri from public.begin_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as pending(id,status,session_uri)), 'https://www.googleapis.com/upload/drive/f524-delivery', 'pending cancellation retains the Drive session URI for retry');
select is((select count(*)::integer from public.finalize_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','drive-race',clock_timestamp())), 0, 'pending cancellation blocks finalization');
select is((select cancelled.id from public.complete_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as cancelled(id)), 'f5240000-0000-4000-8000-000000000210'::uuid, 'cancellation completion returns the upload ID');
select ok((select status = 'CANCELLED' and session_uri is null from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000210'), 'completed cancellation clears the session URI');
select is((select pending.status from public.begin_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as pending(id,status,session_uri)), 'CANCELLED', 'repeated cancellation is idempotent');
select is((select count(*)::integer from public.begin_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000210','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000002')), 0, 'another actor cannot cancel the upload');

select is((select active.status from public.activate_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000209','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','https://www.googleapis.com/upload/drive/f524-activated') as active(id,status,expires_at)), 'UPLOADING', 'reservation activation records the session in UPLOADING');
select ok((select session_uri = 'https://www.googleapis.com/upload/drive/f524-activated' from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000209'), 'activation persists the session URI');
select is((select pending.status from public.begin_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000211','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as pending(id,status,session_uri)), 'CANCEL_PENDING', 'cancelling a reservation without a session keeps a late session revocable');
select is((select count(*)::integer from public.complete_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000211','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001')), 0, 'cancellation without a URI cannot be completed prematurely');
select is((select active.status from public.activate_pendiente_deliverable_upload('f5240000-0000-4000-8000-000000000211','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001','https://www.googleapis.com/upload/drive/f524-late-session') as active(id,status,expires_at)), 'CANCEL_PENDING', 'late activation preserves CANCEL_PENDING instead of reactivating');
select is((select session_uri from public.pendiente_drive_uploads where id='f5240000-0000-4000-8000-000000000211'), 'https://www.googleapis.com/upload/drive/f524-late-session', 'late Drive session URI remains persisted for revocation');
select is((select cancelled.id from public.complete_pendiente_deliverable_upload_cancellation('f5240000-0000-4000-8000-000000000211','f5240000-0000-4000-8000-000000000101','f5240000-0000-4000-8000-000000000001') as cancelled(id)), 'f5240000-0000-4000-8000-000000000211'::uuid, 'late session cancellation completes after revocation');
select is((select cancellation_resolution from public.pendiente_drive_uploads where id='f5240000-0000-4000-8000-000000000211'), 'DRIVE_REVOKED', 'the cancellation resolution is recorded');

set local request.jwt.claim.sub = 'f5240000-0000-4000-8000-000000000001';
select throws_ok($$select public.design_deliver_internal_request('f5240000-0000-4000-8000-000000000102')$$, 22023);
select lives_ok($$select public.design_deliver_internal_request('f5240000-0000-4000-8000-000000000101')$$, 'delivery accepts a completed current-cycle upload');
select ok((select diseno_estatus = 'ENTREGADO' from public.pendientes_tienda where id = 'f5240000-0000-4000-8000-000000000101') and (select count(*) = 1 from public.pendiente_tienda_historial where pendiente_id = 'f5240000-0000-4000-8000-000000000101' and tipo = 'DISENO' and nuevo->>'estatus' = 'ENTREGADO'), 'delivery preserves the Design history transition');
select ok((select status = 'CANCEL_PENDING' and session_uri = 'https://www.googleapis.com/upload/drive/f524-activated' from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000209'), 'delivery marks outstanding upload pending and preserves its session URI');
select ok((select status = 'COMPLETE' and session_uri is null from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000201'), 'delivery leaves the valid completed upload unchanged');
select is((select status from public.pendiente_drive_uploads where id = 'f5240000-0000-4000-8000-000000000204'), 'CANCELLED', 'delivery leaves already cancelled uploads unchanged');

select ok(
  not has_function_privilege('public', 'public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.finalize_pendiente_deliverable_upload(uuid,uuid,uuid,text,timestamp with time zone)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.activate_pendiente_deliverable_upload(uuid,uuid,uuid,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.begin_pendiente_deliverable_upload_cancellation(uuid,uuid,uuid,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.resolve_pendiente_deliverable_session_not_created(uuid,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.resolve_pendiente_deliverable_session_not_created(uuid,uuid,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.resolve_pendiente_deliverable_session_not_created(uuid,uuid,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.complete_pendiente_deliverable_upload_cancellation(uuid,uuid,uuid)', 'EXECUTE'),
  'atomic upload RPCs are service_role-only and delivery remains authenticated by its own permission'
);

select * from finish();
rollback;
