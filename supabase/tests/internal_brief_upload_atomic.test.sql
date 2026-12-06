create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;
begin;
set local search_path = extensions, public;

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values ('f5250000-0000-4000-8000-000000000001','authenticated','authenticated','f525-internal@local.invalid','',now(),now());
insert into public.profiles (user_id,full_name,role_code) values ('f5250000-0000-4000-8000-000000000001','F5.2.3 Internal','internal');
insert into public.app_permissions (code,description) values ('internal.store-tasks.update','local test') on conflict (code) do nothing;
insert into public.role_permissions (role_code,permission_code) values ('internal','internal.store-tasks.update') on conflict do nothing;
insert into public.inventario_sedes (id,codigo,nombre) values ('f5250000-0000-4000-8000-000000000002','F525','F5.2.3 Brief Store');
insert into public.pendientes_tienda (id,sede_id,tipo,titulo,estatus,creado_por,requiere_diseno,instrucciones_diseno,fecha_entrega_diseno)
values ('f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000002','IMPRESION','Brief upload','EN_PROCESO','f5250000-0000-4000-8000-000000000001',true,'Instructions',current_date+2);
insert into public.pendiente_drive_uploads (id,pendiente_id,actor_id,carpeta,file_name,mime_type,file_size,status,expires_at)
values ('f5250000-0000-4000-8000-000000000004','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','BRIEF','brief.pdf','application/pdf',12,'RESERVING',clock_timestamp()+interval '1 day');
insert into public.pendiente_drive_uploads (id,pendiente_id,actor_id,carpeta,file_name,mime_type,file_size,status,expires_at)
values ('f5250000-0000-4000-8000-000000000005','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','BRIEF','brief-late.pdf','application/pdf',12,'RESERVING',clock_timestamp()+interval '1 day');

select no_plan();
select has_function('public','activate_pendiente_brief_upload',array['uuid','uuid','uuid','text'],'brief activation RPC exists');
select has_function('public','finalize_pendiente_brief_upload',array['uuid','uuid','uuid','text','timestamp with time zone'],'brief finalization RPC exists');
select has_function('public','begin_pendiente_brief_upload_cancellation',array['uuid','uuid','uuid','text'],'brief recovery RPC exists');
select has_function('public','complete_pendiente_brief_upload_cancellation',array['uuid','uuid','uuid'],'brief cleanup RPC exists');
select is((select * from public.activate_pendiente_brief_upload('f5250000-0000-4000-8000-000000000004','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','https://www.googleapis.com/upload/drive/f525-brief-session')),'f5250000-0000-4000-8000-000000000004'::uuid,'activation atomically persists the session');
select is((select * from public.finalize_pendiente_brief_upload('f5250000-0000-4000-8000-000000000004','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','f525-drive-file',clock_timestamp())),'f5250000-0000-4000-8000-000000000004'::uuid,'finalization atomically completes the brief reservation');
select ok((select status='COMPLETE' and drive_file_id='f525-drive-file' and completed_at is not null and session_uri is null from public.pendiente_drive_uploads where id='f5250000-0000-4000-8000-000000000004'),'completed metadata is persisted and the session URI is cleared');
select is((select count(*)::integer from public.finalize_pendiente_brief_upload('f5250000-0000-4000-8000-000000000004','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','f525-second',clock_timestamp())),0,'brief finalization is one-shot');
select throws_ok($$select * from public.begin_pendiente_brief_upload_cancellation('f5250000-0000-4000-8000-000000000005','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000099','https://www.googleapis.com/upload/drive/f525-wrong-actor')$$,'42501',null,'brief cancellation rejects an actor without the internal update permission');
select is((select count(*)::integer from public.begin_pendiente_brief_upload_cancellation('f5250000-0000-4000-8000-000000000005','f5250000-0000-4000-8000-000000000099','f5250000-0000-4000-8000-000000000001','https://www.googleapis.com/upload/drive/f525-wrong-task')),0,'brief cancellation requires the actor to own the parent task');
select is((select pending.status from public.begin_pendiente_brief_upload_cancellation('f5250000-0000-4000-8000-000000000005','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001','https://www.googleapis.com/upload/drive/f525-late-brief') as pending(id,status,session_uri)),'CANCEL_PENDING','brief recovery persists a late URI as pending cancellation');
select ok((select session_uri='https://www.googleapis.com/upload/drive/f525-late-brief' from public.pendiente_drive_uploads where id='f5250000-0000-4000-8000-000000000005'),'brief pending cancellation retains the URI for a retry');
select is((select count(*)::integer from public.complete_pendiente_brief_upload_cancellation('f5250000-0000-4000-8000-000000000005','f5250000-0000-4000-8000-000000000003','f5250000-0000-4000-8000-000000000001')),1,'brief cleanup completes only after caller confirms revocation');
select ok((select status='CANCELLED' and session_uri is null and cancellation_resolution='DRIVE_REVOKED' from public.pendiente_drive_uploads where id='f5250000-0000-4000-8000-000000000005'),'brief cleanup records confirmed revocation');
select ok(not has_function_privilege('public','public.activate_pendiente_brief_upload(uuid,uuid,uuid,text)','EXECUTE') and not has_function_privilege('anon','public.finalize_pendiente_brief_upload(uuid,uuid,uuid,text,timestamp with time zone)','EXECUTE') and not has_function_privilege('authenticated','public.activate_pendiente_brief_upload(uuid,uuid,uuid,text)','EXECUTE') and has_function_privilege('service_role','public.finalize_pendiente_brief_upload(uuid,uuid,uuid,text,timestamp with time zone)','EXECUTE') and not has_function_privilege('anon','public.begin_pendiente_brief_upload_cancellation(uuid,uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','public.complete_pendiente_brief_upload_cancellation(uuid,uuid,uuid)','EXECUTE') and has_function_privilege('service_role','public.begin_pendiente_brief_upload_cancellation(uuid,uuid,uuid,text)','EXECUTE') and has_function_privilege('service_role','public.complete_pendiente_brief_upload_cancellation(uuid,uuid,uuid)','EXECUTE'),'brief lifecycle RPCs are service-role-only');

select * from finish();
rollback;
