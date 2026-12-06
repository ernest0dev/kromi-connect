import 'server-only';

import type {
  DesignActor, DesignHistoryEntry, DesignPendingUpload, DesignRequestCapabilities, DesignRequestDetailModel,
  DesignRequestError, DesignRequestListFilters, DesignRequestModel, DesignRequestSource,
  DesignRequestFile, DesignUploadInput, DesignUploadReservation, Result,
} from '@/lib/design-contract';
import { authorizeAction, getAuthContext } from '@/lib/auth/dal';
import { DRIVE_FILE_RULES, getDriveFileRule } from '@/lib/driveFileRules';
import { countDriveFolderFiles, createDriveResumableSession, DriveSessionCreationError, ensurePublicacionDriveFolders, findDriveUploadedFile, listDriveFolderFiles, revokeDriveResumableSession } from '@/lib/googleDrive';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import type { Database } from '@/types/database.types';

type QueueRow = Database['public']['Functions']['get_design_internal_queue']['Returns'][number];
type DetailRow = Database['public']['Functions']['get_design_internal_request']['Returns'][number];
type TimelineRow = Database['public']['Functions']['get_design_internal_timeline']['Returns'][number];
type InternalRequest = DesignRequestModel<'INTERNAL'>;
type AuthContext = NonNullable<Awaited<ReturnType<typeof getAuthContext>>>;
type Permission = Parameters<typeof authorizeAction>[0];
type Authorized = { context: AuthContext } | { error: Result<never> };
type Current = { context: AuthContext; detail: DetailRow } | { error: Result<never> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const success = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = <T = never>(code: DesignRequestError['code'], message: string, sourceCode?: string): Result<T> => ({
  ok: false, error: { code, message, ...(sourceCode ? { sourceCode } : {}) },
});

function classifyError(error: { code?: string; message?: string } | null | undefined): DesignRequestError['code'] {
  if (error?.code === '42501' || /permission|forbidden|permiso|autoriz/i.test(error?.message ?? '')) return 'FORBIDDEN';
  if (error?.code === '23505' || error?.code === '40001') return 'CONFLICT';
  if (error?.code === '22023' || error?.code === 'P0001') return 'INVALID_STATE';
  if (error?.code?.startsWith('08') || /timeout|unavailable|network|fetch|connection/i.test(error?.message ?? '')) return 'UNAVAILABLE';
  return 'SOURCE_ERROR';
}

async function authorize(actor: DesignActor, permissions: readonly Permission[]): Promise<Authorized> {
  let context: AuthContext | null = null;
  for (const permission of permissions) {
    const access = await authorizeAction(permission);
    if (access.error || !access.context) return { error: failure('FORBIDDEN', access.error ?? 'No tienes permiso para realizar esta acción.') };
    if (access.context.user.id !== actor.id || (context && context.user.id !== access.context.user.id)) {
      return { error: failure('FORBIDDEN', 'El actor no coincide con la sesión autenticada.') };
    }
    context = access.context;
  }
  return context ? { context } : { error: failure('FORBIDDEN', 'No se pudo autenticar la sesión.') };
}

function normalizeStatus(value: string): InternalRequest['status'] | null {
  switch (value) {
    case 'SOLICITADO': return 'REQUESTED';
    case 'EN_DISENO': return 'IN_PROGRESS';
    case 'EN_CORRECCION': return 'NEEDS_CHANGES';
    case 'ENTREGADO': return 'DELIVERED';
    default: return null;
  }
}

export function mapInternalDesignRequest(row: QueueRow | DetailRow): InternalRequest | null {
  const status = normalizeStatus(row.diseno_estatus);
  if (!status) return null;
  return {
    id: `INTERNAL:${row.id}`, source: 'INTERNAL', sourceRecordId: row.id,
    title: row.titulo, requesterId: null, requestedAt: row.diseno_solicitado_en,
    instructions: row.instrucciones_diseno ?? '', targetDate: row.fecha_entrega_diseno,
    requestedOutputs: [], status, sourceStatus: row.diseno_estatus,
    designerId: row.disenador_id, startedAt: row.diseno_iniciado_en,
    deliveredAt: 'diseno_entregado_en' in row ? row.diseno_entregado_en : null, priority: null, updatedAt: null,
    sourceData: {
      taskType: row.tipo, storeName: row.sede_nombre, quantity: row.cantidad,
      neededBy: 'fecha_requerida' in row ? row.fecha_requerida : null,
    },
  };
}

async function loadCurrent(id: string, actor: DesignActor, permissions: readonly Permission[]): Promise<Current> {
  if (!UUID.test(id)) return { error: failure('INVALID_INPUT', 'El identificador de la tarea no es válido.') };
  const access = await authorize(actor, permissions);
  if ('error' in access) return access;
  const { data, error } = await access.context.supabase.rpc('get_design_internal_request', { p_pendiente_id: id });
  if (error) return { error: failure(classifyError(error), 'No se pudo consultar la solicitud.', error.code) };
  const detail = data?.[0];
  if (!detail) return { error: failure('NOT_FOUND', 'No se encontró la solicitud de Diseño.') };
  return { context: access.context, detail };
}

function mapTimeline(row: TimelineRow): DesignHistoryEntry {
  return { at: row.at, label: row.label, note: row.note };
}

function matches(request: InternalRequest, filters: DesignRequestListFilters): boolean {
  const search = filters.search?.trim().toLocaleLowerCase();
  if (filters.statuses?.length && !filters.statuses.includes(request.status)) return false;
  if (filters.designerId !== undefined && request.designerId !== filters.designerId) return false;
  if (filters.targetDateFrom && (!request.targetDate || request.targetDate < filters.targetDateFrom)) return false;
  if (filters.targetDateTo && (!request.targetDate || request.targetDate > filters.targetDateTo)) return false;
  return !search || `${request.title} ${request.instructions} ${request.sourceData.taskType} ${request.sourceData.storeName ?? ''}`.toLocaleLowerCase().includes(search);
}

async function transition(id: string, actor: DesignActor, operation: 'start' | 'reopen' | 'deliver'): Promise<Result<void>> {
  const permission = operation === 'deliver' ? 'design.internal.deliver' : 'design.internal.start';
  const current = await loadCurrent(id, actor, ['design.internal.read', permission]);
  if ('error' in current) return current.error;
  const status = current.detail.diseno_estatus;
  if (operation === 'start' && status !== 'SOLICITADO') return failure('INVALID_STATE', 'La solicitud ya no está disponible para iniciar.');
  if (operation === 'reopen' && status !== 'EN_CORRECCION') return failure('INVALID_STATE', 'La solicitud ya no está pendiente de corrección.');
  if (operation === 'deliver' && (status !== 'EN_DISENO' || !current.detail.diseno_iniciado_en)) return failure('INVALID_STATE', 'La solicitud no está en diseño.');
  if (operation === 'deliver') {
    const eligible = await deliveryEligible(current);
    if (!eligible.ok) return eligible;
    if (!eligible.value) return failure('INVALID_STATE', 'Se requiere un entregable creado después del inicio del ciclo actual de Diseño.');
  }
  const rpc = operation === 'start' ? 'design_start_internal_request' : operation === 'reopen' ? 'design_reopen_internal_request' : 'design_deliver_internal_request';
  const { error } = await current.context.supabase.rpc(rpc, { p_pendiente_id: id });
  return error ? failure(classifyError(error), 'No se pudo actualizar la solicitud.', error.code) : success(undefined);
}

async function deliveryEligible(current: Extract<Current, { context: AuthContext }>): Promise<Result<boolean>> {
  if (current.detail.diseno_estatus !== 'EN_DISENO' || !current.detail.diseno_iniciado_en || !current.detail.drive_folder_id) return success(false);
  const { data, error } = await getSupabaseAdmin().from('pendiente_drive_uploads').select('id')
    .eq('pendiente_id', current.detail.id).eq('carpeta', 'ENTREGABLES').eq('status', 'COMPLETE')
    .not('drive_file_id', 'is', null).gt('created_at', current.detail.diseno_iniciado_en).gt('completed_at', current.detail.diseno_iniciado_en).limit(1);
  if (error) return failure(classifyError(error), 'No se pudo comprobar el ciclo de entregables.', error.code);
  return success((data ?? []).length > 0);
}

async function foldersFor(detail: DetailRow) {
  if (!detail.drive_folder_id) throw new Error('La solicitud no tiene carpeta de Drive.');
  if (detail.drive_deliverables_folder_id && detail.drive_brief_folder_id) {
    return { brief: { id: detail.drive_brief_folder_id }, deliverables: { id: detail.drive_deliverables_folder_id } };
  }
  return ensurePublicacionDriveFolders(detail.drive_folder_id);
}

function driveFailure(cause: unknown): Result<never> {
  return failure('UNAVAILABLE', cause instanceof Error ? cause.message : 'No se pudo completar la operación de Drive.');
}

const source: DesignRequestSource<'INTERNAL'> = {
  source: 'INTERNAL',
  async list(filters, actor) {
    const access = await authorize(actor, ['design.internal.read']);
    if ('error' in access) return access.error;
    const { data, error } = await access.context.supabase.rpc('get_design_internal_queue');
    if (error) return failure(classifyError(error), 'No se pudo cargar la cola interna.', error.code);
    const mapped = (data ?? []).map(mapInternalDesignRequest);
    if (mapped.some((request) => request === null)) return failure('SOURCE_ERROR', 'La cola contiene un estado de Diseño no reconocido.');
    return success(mapped.filter((request): request is InternalRequest => !!request && matches(request, filters)));
  },
  async getDetail(id, actor): Promise<Result<DesignRequestDetailModel<'INTERNAL'>>> {
    const current = await loadCurrent(id, actor, ['design.internal.read']);
    if ('error' in current) return current.error;
    const request = mapInternalDesignRequest(current.detail);
    if (!request) return failure('SOURCE_ERROR', 'La solicitud contiene un estado de Diseño no reconocido.');
    const { data, error } = await current.context.supabase.rpc('get_design_internal_timeline', { p_id: id });
    if (error) return failure(classifyError(error), 'No se pudo cargar el historial.', error.code);
    const history = (data ?? []).map(mapTimeline);
    const correction = [...history].reverse().find((entry) => entry.label === 'EN_CORRECCION' && entry.note);
    return success({
      ...request, createdAt: current.detail.creado_en,
      designer: current.detail.disenador_id ? { id: current.detail.disenador_id, name: current.detail.disenador_nombre } : null,
      usageDate: null, copy: null,
      correction: correction?.note ? { text: correction.note, at: correction.at } : null, history,
    });
  },
  async capabilities(request, actor): Promise<Result<DesignRequestCapabilities>> {
    const access = await authorize(actor, ['design.internal.read']);
    if ('error' in access) return access.error;
    const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read']);
    if ('error' in current) return current.error;
    const [start, upload, deliver] = await Promise.all([
      authorize(actor, ['design.internal.start']), authorize(actor, ['design.internal.upload']), authorize(actor, ['design.internal.deliver']),
    ]);
    const status = current.detail.diseno_estatus;
    const canUpload = !('error' in upload) && status === 'EN_DISENO';
    const eligible = !('error' in deliver) ? await deliveryEligible(current) : success(false);
    if (!eligible.ok) return eligible;
    return success({
      start: !('error' in start) && status === 'SOLICITADO',
      reopen: !('error' in start) && status === 'EN_CORRECCION',
      deliver: !('error' in deliver) && eligible.value,
      fileAccess: { BRIEF: { readCompletedFiles: true, readPendingUploads: false }, DELIVERABLE: { readCompletedFiles: true, readPendingUploads: canUpload } },
      uploads: { DELIVERABLE: {
        reserve: canUpload, finalize: canUpload, resumable: canUpload, cancellable: canUpload,
        maxFiles: DRIVE_FILE_RULES.ENTREGABLES.maxFiles, maxBytes: DRIVE_FILE_RULES.ENTREGABLES.maxBytes,
        acceptedMimeTypes: Object.values(DRIVE_FILE_RULES.ENTREGABLES.mimeByExtension),
      } },
    });
  },
  async start(request, actor) { return transition(request.sourceRecordId, actor, 'start'); },
  async reopen(request, actor) { return transition(request.sourceRecordId, actor, 'reopen'); },
  async deliver(request, actor) { return transition(request.sourceRecordId, actor, 'deliver'); },
  async deliverEligibility(request, actor) {
    const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.deliver']);
    if ('error' in current) return current.error;
    const eligible = await deliveryEligible(current);
    if (!eligible.ok) return eligible;
    return success({ eligible: eligible.value, reason: eligible.value ? null : { code: 'INVALID_STATE', message: 'Se requiere un entregable posterior al inicio del ciclo actual.' } });
  },
  uploads: {
    supportedKinds: ['DELIVERABLE'],
    async reserveUpload(kind, request, actor, input: DesignUploadInput): Promise<Result<DesignUploadReservation>> {
      if (kind !== 'DELIVERABLE') return failure('INVALID_INPUT', 'INTERNAL solo admite entregables.');
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.upload']);
      if ('error' in current) return current.error;
      if (current.detail.diseno_estatus !== 'EN_DISENO') return failure('INVALID_STATE', 'La solicitud no admite entregables.');
      const rule = getDriveFileRule('ENTREGABLES', input.fileName);
      if (!rule || input.fileName.trim().length < 1 || input.fileName.length > 180 || !Number.isSafeInteger(input.size) || input.size < 1 || input.size > rule.maxBytes || (input.mimeType && input.mimeType !== rule.mimeType)) {
        return failure('UPLOAD_REJECTED', 'El nombre, formato o tamaño del archivo no está permitido.');
      }
      try {
        const folders = await foldersFor(current.detail);
        const admin = getSupabaseAdmin();
        const { data: uploadId, error } = await admin.rpc('reserve_pendiente_deliverable_upload', {
          p_actor_id: current.context.user.id, p_pendiente_id: current.detail.id, p_file_name: input.fileName,
          p_mime_type: rule.mimeType, p_file_size: input.size,
        });
        if (error || !uploadId) return failure(error ? classifyError(error) : 'CONFLICT', 'No se pudo reservar el entregable.', error?.code);
        let sessionUri: string;
        try {
          sessionUri = await createDriveResumableSession({ folderId: folders.deliverables.id, uploadId, name: input.fileName, mimeType: rule.mimeType, size: input.size });
        } catch (cause) {
          const { error: cancelError } = await admin.rpc('begin_pendiente_deliverable_upload_cancellation', {
            p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id,
          });
          if (cancelError) return failure(classifyError(cancelError), 'No se pudo cerrar la reserva fallida.', cancelError.code);
          if (cause instanceof DriveSessionCreationError && cause.definitelyNotCreated) {
            const { data: resolved, error: resolveError } = await admin.rpc('resolve_pendiente_deliverable_session_not_created', {
              p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id,
            });
            if (resolveError) return failure(classifyError(resolveError), 'La reserva queda pendiente de resolución segura.', resolveError.code);
            if (!resolved?.includes(uploadId)) return failure('CONFLICT', 'La reserva cambió mientras se resolvía el inicio fallido.');
          }
          return driveFailure(cause);
        }
        const { data: activated, error: activationError } = await admin.rpc('activate_pendiente_deliverable_upload', {
          p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id, p_session_uri: sessionUri,
        });
        const activeReservation = activated?.[0];
        if (activationError || !activeReservation || activeReservation.status !== 'UPLOADING' || Date.parse(activeReservation.expires_at) <= Date.now()) {
          const { data: cancellation, error: cancellationError } = await admin.rpc('begin_pendiente_deliverable_upload_cancellation', {
            p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id, p_session_uri: sessionUri,
          });
          if (cancellationError) return failure(classifyError(cancellationError), 'No se pudo iniciar la cancelación de la sesión.', cancellationError.code);
          const pending = cancellation?.[0];
          if (pending?.status === 'CANCELLED') return failure('CONFLICT', 'La reserva ya no está disponible.');
          if (pending?.session_uri) {
            const revoked = await revokeDriveResumableSession(pending.session_uri).catch(() => false);
            if (revoked) {
              const { data: cancelled, error: completeError } = await admin.rpc('complete_pendiente_deliverable_upload_cancellation', {
                p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id,
              });
              if (completeError) return failure(classifyError(completeError), 'No se pudo confirmar la cancelación.', completeError.code);
              if (!cancelled?.includes(uploadId)) return failure('CONFLICT', 'La reserva cambió durante la cancelación.');
            }
          }
          if (activationError) return failure(classifyError(activationError), 'No se pudo activar la carga.', activationError.code);
          return failure('CONFLICT', 'La solicitud o la reserva cambiaron antes de iniciar la carga.');
        }
        return success({ uploadId, fileName: input.fileName, mimeType: rule.mimeType, size: input.size, transfer: { url: sessionUri, resumable: true, expiresAt: activeReservation.expires_at } });
      } catch (cause) { return driveFailure(cause); }
    },
    async finalizeUpload(kind, request, actor, input) {
      if (kind !== 'DELIVERABLE' || !UUID.test(input.uploadId)) return failure('INVALID_INPUT', 'Carga de entregable no válida.');
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.upload']);
      if ('error' in current) return current.error;
      if (current.detail.diseno_estatus !== 'EN_DISENO' || !current.detail.diseno_iniciado_en) return failure('INVALID_STATE', 'La solicitud ya no admite entregables.');
      const admin = getSupabaseAdmin();
      const { data: upload, error } = await admin.from('pendiente_drive_uploads').select('*').eq('id', input.uploadId).eq('pendiente_id', current.detail.id).eq('actor_id', current.context.user.id).eq('carpeta', 'ENTREGABLES').maybeSingle();
      if (error) return failure(classifyError(error), 'No se pudo consultar la carga.', error.code);
      if (!upload) return failure('NOT_FOUND', 'No se encontró la carga de entregable.');
      if (upload.status !== 'UPLOADING' || Date.parse(upload.expires_at) <= Date.now() || Date.parse(upload.created_at) <= Date.parse(current.detail.diseno_iniciado_en)) return failure('CONFLICT', 'La carga ya no pertenece al ciclo actual o venció.');
      try {
        const folders = await foldersFor(current.detail);
        const file = await findDriveUploadedFile(folders.deliverables.id, input.uploadId);
        const driveCreatedAt = Date.parse(file?.createdTime ?? '');
        if (!file || file.size !== Number(upload.file_size) || file.name !== upload.file_name || file.mimeType !== upload.mime_type || !Number.isFinite(driveCreatedAt) || driveCreatedAt <= Date.parse(current.detail.diseno_iniciado_en)) return failure('CONFLICT', 'Drive todavía no confirma un archivo válido del ciclo actual.');
        const { data: finalized, error: finalizeError } = await admin.rpc('finalize_pendiente_deliverable_upload', {
          p_upload_id: input.uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id, p_drive_file_id: file.id, p_drive_created_at: file.createdTime,
        });
        if (finalizeError) return failure(classifyError(finalizeError), 'No se pudo confirmar la carga.', finalizeError.code);
        if (!finalized?.includes(input.uploadId)) return failure('CONFLICT', 'La solicitud o la reserva cambiaron antes de confirmar la carga.');
        return success({ id: file.id, kind, fileName: file.name, mimeType: file.mimeType, size: file.size, url: file.webViewLink, createdAt: file.createdTime || null });
      } catch (cause) { return driveFailure(cause); }
    },
    async resumeUpload(kind, request, actor, uploadId) {
      if (kind !== 'DELIVERABLE' || !UUID.test(uploadId)) return failure('INVALID_INPUT', 'Carga de entregable no válida.');
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.upload']);
      if ('error' in current) return current.error;
      if (current.detail.diseno_estatus !== 'EN_DISENO' || !current.detail.diseno_iniciado_en) return failure('INVALID_STATE', 'La solicitud ya no admite cargas.');
      const { data: upload, error } = await getSupabaseAdmin().from('pendiente_drive_uploads').select('*').eq('id', uploadId).eq('pendiente_id', current.detail.id).eq('actor_id', current.context.user.id).eq('carpeta', 'ENTREGABLES').maybeSingle();
      if (error) return failure(classifyError(error), 'No se pudo consultar la carga.', error.code);
      if (!upload) return failure('NOT_FOUND', 'No se encontró una carga operable.');
      if (upload.status !== 'UPLOADING' || !upload.session_uri || Date.parse(upload.expires_at) <= Date.now() || Date.parse(upload.created_at) <= Date.parse(current.detail.diseno_iniciado_en)) return failure('INVALID_STATE', 'La sesión venció o pertenece a un ciclo anterior.');
      return success({ uploadId, fileName: upload.file_name, mimeType: upload.mime_type, size: Number(upload.file_size), transfer: { url: upload.session_uri, resumable: true, expiresAt: upload.expires_at } });
    },
    async cancelUpload(kind, request, actor, uploadId) {
      if (kind !== 'DELIVERABLE' || !UUID.test(uploadId)) return failure('INVALID_INPUT', 'Carga de entregable no válida.');
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.upload']);
      if ('error' in current) return current.error;
      const admin = getSupabaseAdmin();
      const { data: existing, error: readError } = await admin.from('pendiente_drive_uploads').select('status,session_uri').eq('id', uploadId).eq('pendiente_id', current.detail.id).eq('actor_id', current.context.user.id).eq('carpeta', 'ENTREGABLES').maybeSingle();
      if (readError) return failure(classifyError(readError), 'No se pudo comprobar la carga.', readError.code);
      if (!existing) return failure('NOT_FOUND', 'No se encontró una carga cancelable.');
      if (existing.status !== 'CANCEL_PENDING' && current.detail.diseno_estatus !== 'EN_DISENO') return failure('INVALID_STATE', 'La solicitud ya no admite cancelar cargas.');
      const { data: cancellation, error } = await admin.rpc('begin_pendiente_deliverable_upload_cancellation', {
        p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id,
      });
      if (error) return failure(classifyError(error), 'No se pudo iniciar la cancelación.', error.code);
      const pending = cancellation?.[0];
      if (!pending) return failure('NOT_FOUND', 'No se encontró una carga cancelable.');
      if (pending.status === 'CANCELLED') return success(undefined);
      if (!pending.session_uri) return failure('UNAVAILABLE', 'La creación de sesión aún no se ha resuelto; la cancelación permanece pendiente.');
      const revoked = await revokeDriveResumableSession(pending.session_uri).catch(() => false);
      if (!revoked) return failure('UNAVAILABLE', 'No se pudo revocar la sesión; se conserva CANCEL_PENDING.');
      const { data: cancelled, error: completeError } = await admin.rpc('complete_pendiente_deliverable_upload_cancellation', {
        p_upload_id: uploadId, p_pendiente_id: current.detail.id, p_actor_id: current.context.user.id,
      });
      if (completeError) return failure(classifyError(completeError), 'No se pudo confirmar la cancelación.', completeError.code);
      return cancelled?.includes(uploadId) ? success(undefined) : failure('CONFLICT', 'La reserva cambió durante la cancelación.');
    },
    async listFiles(kind, request, actor): Promise<Result<readonly DesignRequestFile[]>> {
      if (kind !== 'BRIEF' && kind !== 'DELIVERABLE') return failure('INVALID_INPUT', 'Tipo de archivo no compatible.');
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read']);
      if ('error' in current) return current.error;
      try {
        const folders = await foldersFor(current.detail);
        const folderId = kind === 'BRIEF' ? folders.brief.id : folders.deliverables.id;
        const files = await listDriveFolderFiles(folderId);
        const briefFileCount = await countDriveFolderFiles(folders.brief.id);
        const { error: syncError } = await getSupabaseAdmin().rpc('sync_pendiente_drive_brief', {
          p_pendiente_id: current.detail.id, p_brief_folder_id: folders.brief.id,
          p_deliverables_folder_id: folders.deliverables.id, p_file_count: Math.min(briefFileCount, 10),
        });
        if (syncError) return failure(classifyError(syncError), 'No se pudieron sincronizar las carpetas de Drive.', syncError.code);
        return success(files.map((file) => ({ id: file.id, kind, fileName: file.name, mimeType: file.mimeType, size: file.size, url: file.webViewLink, createdAt: file.createdTime || null })));
      } catch (cause) { return driveFailure(cause); }
    },
    async listPendingUploads(kind, request, actor): Promise<Result<readonly DesignPendingUpload[]>> {
      if (kind !== 'DELIVERABLE') {
        const read = await authorize(actor, ['design.internal.read']);
        return 'error' in read ? read.error : success([]);
      }
      const current = await loadCurrent(request.sourceRecordId, actor, ['design.internal.read', 'design.internal.upload']);
      if ('error' in current) return current.error;
      const inDesign = current.detail.diseno_estatus === 'EN_DISENO';
      const { data, error } = await getSupabaseAdmin().from('pendiente_drive_uploads').select('id,file_name,mime_type,file_size,status,expires_at')
        .eq('pendiente_id', current.detail.id).eq('actor_id', current.context.user.id).eq('carpeta', 'ENTREGABLES')
        .in('status', inDesign ? ['RESERVING', 'UPLOADING', 'CANCEL_PENDING'] : ['CANCEL_PENDING']);
      if (error) return failure(classifyError(error), 'No se pudieron consultar las cargas pendientes.', error.code);
      const visible = (data ?? []).filter((item) => item.status === 'CANCEL_PENDING' || Date.parse(item.expires_at) > Date.now());
      return success(visible.map((item) => ({
        id: item.id, kind: 'DELIVERABLE', fileName: item.file_name, mimeType: item.mime_type, size: Number(item.file_size),
        status: item.status === 'CANCEL_PENDING' ? 'CANCEL_PENDING' : item.status === 'RESERVING' ? 'RESERVING' : 'UPLOADING', expiresAt: item.expires_at,
      })));
    },
  },
};

/** Resolve a caller-owned upload only after session identity and permission are verified. */
export async function resolveInternalUploadRequestId(uploadId: string, actor: DesignActor): Promise<Result<string>> {
  if (!UUID.test(uploadId)) return failure('INVALID_INPUT', 'Carga de entregable no válida.');
  const access = await authorize(actor, ['design.internal.read', 'design.internal.upload']);
  if ('error' in access) return access.error;
  const { data, error } = await getSupabaseAdmin().from('pendiente_drive_uploads').select('pendiente_id')
    .eq('id', uploadId).eq('actor_id', access.context.user.id).eq('carpeta', 'ENTREGABLES').maybeSingle();
  if (error) return failure(classifyError(error), 'No se pudo consultar la carga.', error.code);
  return data?.pendiente_id ? success(data.pendiente_id) : failure('NOT_FOUND', 'No se encontró una carga operable.');
}

export default source;
