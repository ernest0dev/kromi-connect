$ErrorActionPreference = 'Stop'

$databaseContainer = docker ps --filter 'name=supabase_db_kromi-connect' --format '{{.Names}}' | Select-Object -First 1
if (-not $databaseContainer) { throw 'El contenedor Postgres local de Supabase no está activo.' }

$taskId = 'f5230000-0000-4000-8000-000000000001'
$uploadId = 'f5230000-0000-4000-8000-000000000002'
$upload2Id = 'f5230000-0000-4000-8000-000000000005'
$actorId = 'f5230000-0000-4000-8000-000000000003'
$storeId = 'f5230000-0000-4000-8000-000000000004'
$permissionsAdded = @()
$grantsAdded = @()
$script:ActiveJobs = @()

function Invoke-LocalSql([string]$Sql) {
  $output = docker exec $databaseContainer psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -A -t -c $Sql
  if ($LASTEXITCODE -ne 0) { throw "Falló SQL local: $output" }
  return ($output -join "`n").Trim()
}

function Start-CompetingSql([string]$Sql, [string]$ApplicationName) {
  $job = Start-Job -ScriptBlock {
    param($ContainerName, $Query, $AppName)
    $output = docker exec $ContainerName psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -A -t -c "set statement_timeout='60s'; set application_name='$AppName'; $Query"
    if ($LASTEXITCODE -ne 0) { throw "Falló SQL concurrente: $Query -- $output" }
    $output
  } -ArgumentList $databaseContainer, $Sql, $ApplicationName
  $script:ActiveJobs += $job
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $sleeping = Invoke-LocalSql "select count(*) from pg_stat_activity where application_name='$ApplicationName' and wait_event='PgSleep'"
    if ($sleeping -eq '1') { return $job }
    if ($job.State -eq 'Failed' -or $job.State -eq 'Completed') {
      $output = Receive-Job $job -ErrorAction SilentlyContinue
      throw "La sesión $ApplicationName terminó antes de quedar bloqueada. $output"
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "La sesión $ApplicationName no alcanzó la barrera PgSleep dentro del timeout."
}

function Start-BlockedSql([string]$Sql, [string]$ApplicationName) {
  $job = Start-Job -ScriptBlock {
    param($ContainerName, $Query, $AppName)
    $output = docker exec $ContainerName psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -A -t -c "set statement_timeout='60s'; set application_name='$AppName'; $Query"
    if ($LASTEXITCODE -ne 0) { throw "Falló SQL bloqueado: $Query -- $output" }
    $output
  } -ArgumentList $databaseContainer, $Sql, $ApplicationName
  $script:ActiveJobs += $job
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $waiting = Invoke-LocalSql "select count(*) from pg_stat_activity where application_name='$ApplicationName' and wait_event_type='Lock'"
    if ($waiting -eq '1') { return $job }
    if ($job.State -eq 'Failed' -or $job.State -eq 'Completed') { throw "La sesión $ApplicationName terminó sin esperar el lock." }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "La sesión $ApplicationName no llegó a esperar un lock dentro del timeout."
}

function Finish-CompetingSql($Job) {
  try {
    Wait-Job -Job $Job -Timeout 60 | Out-Null
    if ($Job.State -ne 'Completed') { throw "La sesión concurrente $($Job.Id) no terminó dentro del timeout." }
    $output = Receive-Job -Job $Job -Wait
    return ($output -join "`n").Trim()
  }
  finally {
    Remove-Job -Job $Job -Force -ErrorAction SilentlyContinue
    $script:ActiveJobs = @($script:ActiveJobs | Where-Object { $_.Id -ne $Job.Id })
  }
}

function Stop-ActiveJobs {
  foreach ($job in @($script:ActiveJobs)) {
    Stop-Job -Job $job -ErrorAction SilentlyContinue
    Wait-Job -Job $job -Timeout 5 -ErrorAction SilentlyContinue | Out-Null
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  }
  $script:ActiveJobs = @()
}

function Reset-Fixture([string]$UploadStatus = 'UPLOADING') {
  Invoke-LocalSql @"
update public.pendientes_tienda set estatus='EN_PROCESO', archivado_en=null,
  diseno_estatus='EN_DISENO', diseno_iniciado_en=clock_timestamp()-interval '1 hour', diseno_entregado_en=null
where id='$taskId';
update public.pendiente_drive_uploads set status='$UploadStatus',
  session_uri=case when '$UploadStatus'='COMPLETE' then null else 'https://www.googleapis.com/upload/drive/f523-session' end,
  drive_file_id=case when '$UploadStatus'='COMPLETE' then 'drive-ready' else null end,
  completed_at=case when '$UploadStatus'='COMPLETE' then clock_timestamp()-interval '30 minutes' else null end,
  expires_at=clock_timestamp()+interval '1 day'
where id='$uploadId';
update public.pendiente_drive_uploads set status='UPLOADING',session_uri='https://www.googleapis.com/upload/drive/f523-session-2',drive_file_id=null,completed_at=null,expires_at=clock_timestamp()+interval '1 day' where id='$upload2Id';
"@ | Out-Null
}

$collision = Invoke-LocalSql "select (select count(*) from auth.users where id='$actorId') + (select count(*) from public.profiles where user_id='$actorId') + (select count(*) from public.inventario_sedes where id='$storeId') + (select count(*) from public.pendientes_tienda where id='$taskId') + (select count(*) from public.pendiente_drive_uploads where id in ('$uploadId','$upload2Id'))"
if ($collision -ne '0') { throw 'Los UUID de fixture F5.2.3 ya existen en la base local; se detiene sin alterar esos datos.' }

try {
  foreach ($permission in @('design.internal.upload','design.internal.deliver')) {
    $exists = Invoke-LocalSql "select exists(select 1 from public.app_permissions where code='$permission')"
    if ($exists -ne 't') {
      Invoke-LocalSql "insert into public.app_permissions(code,description) values ('$permission','Local-only F5.2.3 concurrency test permission')" | Out-Null
      $permissionsAdded += $permission
    }
  }
  foreach ($permission in @('design.internal.upload','design.internal.deliver')) {
    $exists = Invoke-LocalSql "select exists(select 1 from public.role_permissions where role_code='design' and permission_code='$permission')"
    if ($exists -ne 't') {
      Invoke-LocalSql "insert into public.role_permissions(role_code,permission_code) values ('design','$permission') on conflict do nothing" | Out-Null
      $grantsAdded += $permission
    }
  }

  Invoke-LocalSql @"
insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values ('$actorId','authenticated','authenticated','f523-design@local.invalid','',now(),now()) on conflict (id) do nothing;
insert into public.profiles (user_id,full_name,role_code)
values ('$actorId','F5.2.3 concurrency designer','design') on conflict (user_id) do update set role_code='design';
insert into public.inventario_sedes (id,codigo,nombre) values ('$storeId','F523C','F5.2.3 concurrency store') on conflict (id) do nothing;
insert into public.pendientes_tienda (id,sede_id,tipo,titulo,estatus,creado_por,requiere_diseno,instrucciones_diseno,fecha_entrega_diseno,diseno_estatus,diseno_iniciado_en)
values ('$taskId','$storeId','IMPRESION','F5.2.3 concurrency','EN_PROCESO','$actorId',true,'local test',current_date+2,'EN_DISENO',clock_timestamp()-interval '1 hour')
on conflict (id) do update set estatus='EN_PROCESO',archivado_en=null,diseno_estatus='EN_DISENO',diseno_iniciado_en=clock_timestamp()-interval '1 hour',diseno_entregado_en=null;
insert into public.pendiente_drive_uploads (id,pendiente_id,actor_id,carpeta,file_name,mime_type,file_size,session_uri,status,expires_at)
values ('$uploadId','$taskId','$actorId','ENTREGABLES','fixture.pdf','application/pdf',12,'https://www.googleapis.com/upload/drive/f523-session','UPLOADING',clock_timestamp()+interval '1 day')
on conflict (id) do update set status='UPLOADING',session_uri='https://www.googleapis.com/upload/drive/f523-session',drive_file_id=null,completed_at=null,expires_at=clock_timestamp()+interval '1 day';
insert into public.pendiente_drive_uploads (id,pendiente_id,actor_id,carpeta,file_name,mime_type,file_size,session_uri,status,expires_at)
values ('$upload2Id','$taskId','$actorId','ENTREGABLES','fixture-2.pdf','application/pdf',13,'https://www.googleapis.com/upload/drive/f523-session-2','UPLOADING',clock_timestamp()+interval '1 day')
on conflict (id) do update set status='UPLOADING',session_uri='https://www.googleapis.com/upload/drive/f523-session-2',drive_file_id=null,completed_at=null,expires_at=clock_timestamp()+interval '1 day';
"@ | Out-Null

  # Cancellation serializes first; finalize waits, then sees CANCEL_PENDING.
  Reset-Fixture
  $canceller = Start-CompetingSql "begin; select id from public.pendientes_tienda where id='$taskId' for update; select * from public.begin_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId',null); select pg_sleep(12); commit;" 'f523-cancel-first'
  $finalizer = Start-BlockedSql "select count(*) from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-cancel-race',clock_timestamp())" 'f523-finalize-waits-cancel'
  Finish-CompetingSql $canceller | Out-Null
  $finalized = Finish-CompetingSql $finalizer
  if ($finalized -ne '0') { throw "La finalización posterior a CANCEL_PENDING produjo $finalized filas." }

  # Finalization serializes first; cancellation waits and cannot undo COMPLETE.
  Reset-Fixture
  $finalizer = Start-CompetingSql "begin; select id from public.pendientes_tienda where id='$taskId' for update; select * from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-final-first',clock_timestamp()); select pg_sleep(20); commit;" 'f523-finalize-first'
  $cancellation = Start-BlockedSql "select count(*) from public.begin_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId',null)" 'f523-cancel-waits-finalize'
  Finish-CompetingSql $finalizer | Out-Null
  $cancelResult = Finish-CompetingSql $cancellation
  $finalState = Invoke-LocalSql "select status from public.pendiente_drive_uploads where id='$uploadId'"
  if ($cancelResult -ne '0' -or $finalState -ne 'COMPLETE') { throw "La cancelación alteró finalización previa: $cancelResult / $finalState" }

  # Delivery serializes first; a later finalizer cannot complete after delivery.
  Reset-Fixture 'COMPLETE'
  $delivery = Start-CompetingSql "begin; set local request.jwt.claim.sub='$actorId'; select public.design_deliver_internal_request('$taskId'); select pg_sleep(20); commit;" 'f523-delivery-first'
  $finalizer = Start-BlockedSql "select count(*) from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-after-delivery',clock_timestamp())" 'f523-finalize-waits-delivery'
  Finish-CompetingSql $delivery | Out-Null
  $finalized = Finish-CompetingSql $finalizer
  if ($finalized -ne '0') { throw "La finalización posterior a la entrega produjo $finalized filas." }
  $deliveryUploads = Invoke-LocalSql "select status||':'||coalesce(session_uri,'') from public.pendiente_drive_uploads where id='$upload2Id'"
  if ($deliveryUploads -ne 'CANCEL_PENDING:https://www.googleapis.com/upload/drive/f523-session-2') { throw "La entrega no dejó la segunda sesión pendiente de revocación: $deliveryUploads" }
  if ((Invoke-LocalSql "select status from public.pendiente_drive_uploads where id='$uploadId'") -ne 'COMPLETE') { throw 'La entrega alteró el entregable COMPLETE.' }

  # Finalization commits first; delivery then observes COMPLETE from this cycle.
  Reset-Fixture
  $finalizer = Start-CompetingSql "begin; select id from public.pendientes_tienda where id='$taskId' for update; select * from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-before-delivery',clock_timestamp()); select pg_sleep(20); commit;" 'f523-finalize-before-delivery'
  $delivery = Start-Job -ScriptBlock {
    param($ContainerName, $Query)
    $output = docker exec $ContainerName psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -A -t -c "set statement_timeout='60s'; set application_name='f523-delivery-waits'; set request.jwt.claim.sub='$using:actorId'; $Query"
    if ($LASTEXITCODE -ne 0) { throw "Falló entrega concurrente: $output" }
    $output
  } -ArgumentList $databaseContainer, "select public.design_deliver_internal_request('$taskId')"
  $script:ActiveJobs += $delivery
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $waiting = Invoke-LocalSql "select count(*) from pg_stat_activity where application_name='f523-delivery-waits' and wait_event_type='Lock'"
    if ($waiting -eq '1') { break }
    if ($delivery.State -eq 'Failed' -or $delivery.State -eq 'Completed') { throw 'La entrega terminó antes de esperar el lock de la finalización.' }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  if ($waiting -ne '1') { throw 'La entrega no esperó el lock de la finalización dentro del timeout.' }
  Finish-CompetingSql $finalizer | Out-Null
  Finish-CompetingSql $delivery | Out-Null
  $deliveredState = Invoke-LocalSql "select diseno_estatus from public.pendientes_tienda where id='$taskId'"
  if ($deliveredState -ne 'ENTREGADO') { throw "La entrega posterior no consumió el entregable finalizado: $deliveredState" }

  # CANCEL_PENDING is committed before external Drive revocation; it remains
  # unfinalizable throughout that external operation.
  Reset-Fixture
  Invoke-LocalSql "select * from public.begin_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId',null)" | Out-Null
  $revocation = Start-CompetingSql "select pg_sleep(2)" 'f523-drive-revocation'
  $finalized = Invoke-LocalSql "select count(*) from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-during-revoke',clock_timestamp())"
  Finish-CompetingSql $revocation | Out-Null
  if ($finalized -ne '0') { throw "La finalización durante la revocación produjo $finalized filas." }
  Invoke-LocalSql "select * from public.complete_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId')" | Out-Null
  $cancelledState = Invoke-LocalSql "select status from public.pendiente_drive_uploads where id='$uploadId'"
  if ($cancelledState -ne 'CANCELLED') { throw "La cancelación no terminó después de la revocación: $cancelledState" }

  # Missing URI is not proof that Drive never created a session.
  Reset-Fixture 'RESERVING'
  Invoke-LocalSql "update public.pendiente_drive_uploads set session_uri=null where id='$uploadId'; select * from public.begin_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId',null);" | Out-Null
  $premature = Invoke-LocalSql "select count(*) from public.complete_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId')"
  if ($premature -ne '0' -or (Invoke-LocalSql "select status from public.pendiente_drive_uploads where id='$uploadId'") -ne 'CANCEL_PENDING') { throw 'Cancellation without a URI completed too early.' }
  $lateState = Invoke-LocalSql "select status from public.activate_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','https://www.googleapis.com/upload/drive/f523-late-session')"
  if ($lateState -ne 'CANCEL_PENDING' -or (Invoke-LocalSql "select session_uri from public.pendiente_drive_uploads where id='$uploadId'") -ne 'https://www.googleapis.com/upload/drive/f523-late-session') { throw 'The late URI was lost or reactivated.' }
  Invoke-LocalSql "select * from public.complete_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId')" | Out-Null

  Reset-Fixture
  Invoke-LocalSql "update public.pendiente_drive_uploads set created_at=(select diseno_iniciado_en-interval '1 second' from public.pendientes_tienda where id='$taskId') where id='$uploadId'" | Out-Null
  if ((Invoke-LocalSql "select count(*) from public.finalize_pendiente_deliverable_upload('$uploadId','$taskId','$actorId','drive-old-cycle',clock_timestamp())") -ne '0') { throw 'A previous-cycle reservation was finalized.' }

  Reset-Fixture
  Invoke-LocalSql "update public.pendientes_tienda set diseno_estatus='ENTREGADO' where id='$taskId'; update public.pendiente_drive_uploads set status='CANCEL_PENDING' where id='$uploadId';" | Out-Null
  Invoke-LocalSql "select * from public.begin_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId',null); select * from public.complete_pendiente_deliverable_upload_cancellation('$uploadId','$taskId','$actorId');" | Out-Null
  if ((Invoke-LocalSql "select status from public.pendiente_drive_uploads where id='$uploadId'") -ne 'CANCELLED') { throw 'Cleanup after delivery failed.' }

  Write-Output 'PASS: cancellation-first blocks finalization after CANCEL_PENDING'
  Write-Output 'PASS: finalization-first prevents later cancellation'
  Write-Output 'PASS: delivery-first blocks finalization after delivery'
  Write-Output 'PASS: finalization-first allows delivery after committed COMPLETE'
  Write-Output 'PASS: committed CANCEL_PENDING blocks finalization during external revocation'
  Write-Output 'PASS: missing URI remains pending until a late URI is persisted and cancelled'
  Write-Output 'PASS: previous-cycle reservation cannot finalize'
  Write-Output 'PASS: cancellation cleanup can retry after delivery'
}
finally {
  Stop-ActiveJobs
  try {
    Invoke-LocalSql "delete from public.pendiente_drive_uploads where id in ('$uploadId','$upload2Id'); delete from public.pendientes_tienda where id='$taskId'; delete from public.inventario_sedes where id='$storeId';" | Out-Null
  }
  finally {
    foreach ($permission in $grantsAdded) { Invoke-LocalSql "delete from public.role_permissions where role_code='design' and permission_code='$permission'" | Out-Null }
    foreach ($permission in $permissionsAdded) { Invoke-LocalSql "delete from public.app_permissions where code='$permission'" | Out-Null }
    Invoke-LocalSql "delete from public.profiles where user_id='$actorId'; delete from auth.users where id='$actorId';" | Out-Null
  }
}
