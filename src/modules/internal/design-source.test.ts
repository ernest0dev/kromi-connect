jest.mock('server-only', () => ({}));
jest.mock('@/lib/auth/dal', () => ({ authorizeAction: jest.fn() }));
jest.mock('@/lib/supabaseClient', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/driveFileRules', () => ({ DRIVE_FILE_RULES: { ENTREGABLES: { maxFiles: 20, maxBytes: 500_000_000, mimeByExtension: { '.pdf': 'application/pdf' } } }, getDriveFileRule: jest.fn() }));
jest.mock('@/lib/googleDrive', () => ({
  countDriveFolderFiles: jest.fn(), createDriveResumableSession: jest.fn(), ensurePublicacionDriveFolders: jest.fn(), findDriveUploadedFile: jest.fn(),
  listDriveFolderFiles: jest.fn(), revokeDriveResumableSession: jest.fn(),
  DriveSessionCreationError: class DriveSessionCreationError extends Error { constructor(message: string, readonly definitelyNotCreated: boolean) { super(message); } },
}));

import { authorizeAction } from '@/lib/auth/dal';
import { countDriveFolderFiles, createDriveResumableSession, DriveSessionCreationError, ensurePublicacionDriveFolders, findDriveUploadedFile, listDriveFolderFiles, revokeDriveResumableSession } from '@/lib/googleDrive';
import { getDriveFileRule } from '@/lib/driveFileRules';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import type { Database } from '@/types/database.types';
import source, { mapInternalDesignRequest } from './design-source';

const actorId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
const uploadId = '00000000-0000-4000-8000-000000000003';
const queueRow: Database['public']['Functions']['get_design_internal_queue']['Returns'][number] = {
  id: requestId, titulo: 'Cartel de temporada', tipo: 'IMPRESION', sede_nombre: 'Tienda Centro', cantidad: 4,
  instrucciones_diseno: 'Usar el brief de Drive.', fecha_entrega_diseno: '2026-12-10', diseno_estatus: 'SOLICITADO',
  disenador_id: actorId, diseno_solicitado_en: '2026-12-01T10:00:00Z', diseno_iniciado_en: '2026-12-02T10:00:00Z',
  drive_folder_id: 'root', drive_brief_folder_id: 'brief', drive_deliverables_folder_id: 'deliverables',
};
const detailRow: Database['public']['Functions']['get_design_internal_request']['Returns'][number] = {
  ...queueRow, diseno_iniciado_en: '2026-12-02T10:00:00Z', diseno_entregado_en: '2026-12-03T10:00:00Z', creado_en: '2026-11-30T10:00:00Z',
  fecha_requerida: '2026-12-12', disenador_id: actorId, disenador_nombre: 'Ana',
};
const upload = {
  id: uploadId, pendiente_id: requestId, actor_id: actorId, carpeta: 'ENTREGABLES', status: 'UPLOADING', file_size: 15,
  file_name: 'pieza.pdf', mime_type: 'application/pdf', expires_at: '2099-01-01T00:00:00Z',
  session_uri: 'https://www.googleapis.com/upload/drive/session', drive_file_id: null, created_at: '2026-12-02T11:00:00Z', completed_at: null,
};

function setup(options: {
  denied?: readonly string[]; identity?: string; status?: string; noDetail?: boolean; rpcError?: string; eligibleUpload?: boolean;
  uploadRow?: Partial<typeof upload> | null; uploadError?: string; adminRpcError?: string; finalizedIds?: string[];
  cancellationStatus?: string; cancellationUri?: string | null; activationStatus?: string;
} = {}) {
  const calls: string[] = [];
  const supabase = { rpc: jest.fn(async (name: string) => {
    calls.push(name);
    if (options.rpcError === name) return { data: null, error: { code: '22023', message: 'invalid state' } };
    if (name === 'get_design_internal_queue') return { data: [queueRow], error: null };
    if (name === 'get_design_internal_request') return { data: options.noDetail ? [] : [{ ...detailRow, diseno_estatus: options.status ?? detailRow.diseno_estatus }], error: null };
    if (name === 'get_design_internal_timeline') return { data: [{ at: '2026-12-03T10:00:00Z', label: 'EN_CORRECCION', note: 'Ajustar el texto.' }], error: null };
    return { data: null, error: null };
  }) };
  const query: Record<string, jest.Mock> = {};
  let selected = '';
  const filters: Record<string, unknown> = {};
  let updateValues: Record<string, unknown> = {};
  for (const method of ['select', 'update', 'eq', 'in', 'gt', 'not', 'limit']) query[method] = jest.fn((...args: unknown[]) => {
    if (method === 'select') selected = String(args[0]);
    if (method === 'update') updateValues = args[0] as Record<string, unknown>;
    if (method === 'eq') filters[String(args[0])] = args[1];
    return query;
  });
  query.maybeSingle = jest.fn(async () => {
    if (options.uploadError) return { data: null, error: { code: 'XX000', message: 'query failed' } };
    const candidate = { ...upload, ...(options.uploadRow ?? {}) };
    const data = options.uploadRow === null || Object.entries(filters).some(([key, value]) => (candidate as Record<string, unknown>)[key] !== value)
      ? null : selected === 'id,expires_at' ? { id: uploadId, expires_at: upload.expires_at } : selected === 'id' ? { id: uploadId } : candidate;
    return { data, error: null };
  });
  query.then = jest.fn((resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve({ data: options.eligibleUpload ? [{ id: uploadId }] : [], error: null }).then(resolve, reject));
  const admin = { from: jest.fn(() => query), rpc: jest.fn(async (name: string) => {
    if (options.adminRpcError === name) return { data: null, error: { code: '22023', message: 'rpc failed' } };
    if (name === 'reserve_pendiente_deliverable_upload') return { data: uploadId, error: null };
    if (name === 'activate_pendiente_deliverable_upload') return { data: [{ id: uploadId, status: options.activationStatus ?? 'UPLOADING', expires_at: upload.expires_at }], error: null };
    if (name === 'begin_pendiente_deliverable_upload_cancellation') return { data: [{ id: uploadId, status: options.cancellationStatus ?? 'CANCEL_PENDING', session_uri: options.cancellationUri === undefined ? upload.session_uri : options.cancellationUri }], error: null };
    if (name === 'complete_pendiente_deliverable_upload_cancellation') return { data: [uploadId], error: null };
    if (name === 'resolve_pendiente_deliverable_session_not_created') return { data: [uploadId], error: null };
    if (name === 'finalize_pendiente_deliverable_upload') return { data: options.finalizedIds ?? [uploadId], error: null };
    return { data: null, error: null };
  }) };
  jest.mocked(getSupabaseAdmin).mockImplementation(() => { calls.push('service-role'); return admin as never; });
  jest.mocked(authorizeAction).mockImplementation(async (permission) => {
    calls.push(permission);
    return options.denied?.includes(permission)
      ? { context: null, error: 'Sin permiso.' }
      : { context: { user: { id: options.identity ?? actorId }, profile: { full_name: 'Ana', role_code: 'admin' }, role: 'admin', supabase } as never, error: null };
  });
  return { calls, supabase, admin, query, getUpdateValues: () => updateValues };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getDriveFileRule).mockReturnValue({ mimeType: 'application/pdf', maxBytes: 500_000_000, maxFiles: 20 } as never);
  jest.mocked(createDriveResumableSession).mockResolvedValue(upload.session_uri!);
  jest.mocked(countDriveFolderFiles).mockResolvedValue(1);
  jest.mocked(ensurePublicacionDriveFolders).mockResolvedValue({ brief: { id: 'brief', url: null }, deliverables: { id: 'deliverables', url: null } });
  jest.mocked(findDriveUploadedFile).mockResolvedValue({ id: 'drive-file', name: 'pieza.pdf', mimeType: 'application/pdf', size: 15, createdTime: '2026-12-04T10:00:00Z', webViewLink: null, thumbnailLink: null });
  jest.mocked(listDriveFolderFiles).mockResolvedValue([]);
  jest.mocked(revokeDriveResumableSession).mockResolvedValue(true);
});

describe('Internal Design source', () => {
  it('maps source fields, qualified identity, Design status, and absent values without conflating dates', () => {
    const model = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_CORRECCION' });
    expect(model).toMatchObject({
      id: `INTERNAL:${requestId}`, sourceRecordId: requestId, status: 'NEEDS_CHANGES', sourceStatus: 'EN_CORRECCION',
      requesterId: null, priority: null, requestedOutputs: [], updatedAt: null,
      targetDate: '2026-12-10', sourceData: { taskType: 'IMPRESION', storeName: 'Tienda Centro', quantity: 4, neededBy: '2026-12-12' },
    });
    expect(mapInternalDesignRequest({ ...queueRow, diseno_estatus: 'EN_DISENO' })?.status).toBe('IN_PROGRESS');
    expect(mapInternalDesignRequest({ ...queueRow, diseno_estatus: 'ENTREGADO' })?.status).toBe('DELIVERED');
    expect(mapInternalDesignRequest({ ...queueRow, diseno_estatus: 'FUTURE' })).toBeNull();
  });

  it('lists through the authorized queue RPC and filters normalized models', async () => {
    const { supabase } = setup();
    expect(await source.list({ statuses: ['REQUESTED'], search: 'centro' }, { id: actorId })).toMatchObject({ ok: true, value: [{ id: `INTERNAL:${requestId}` }] });
    expect(supabase.rpc).toHaveBeenCalledWith('get_design_internal_queue');
  });

  it('reads detail and timeline without inventing actors or correction metadata', async () => {
    setup({ status: 'EN_DISENO' });
    expect(await source.getDetail(requestId, { id: actorId })).toMatchObject({ ok: true, value: {
      createdAt: detailRow.creado_en, designer: { id: actorId, name: 'Ana' }, correction: { text: 'Ajustar el texto.' },
      history: [{ at: '2026-12-03T10:00:00Z', label: 'EN_CORRECCION', note: 'Ajustar el texto.' }],
    } });
  });

  it('rejects insufficient permissions and actor mismatch before Service Role access', async () => {
    const denied = setup({ denied: ['design.internal.read'] });
    expect(await source.list({}, { id: actorId })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(denied.supabase.rpc).not.toHaveBeenCalled(); expect(getSupabaseAdmin).not.toHaveBeenCalled();
    const mismatch = setup({ identity: '00000000-0000-4000-8000-000000000099' });
    expect(await source.getDetail(requestId, { id: actorId })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(mismatch.supabase.rpc).not.toHaveBeenCalled(); expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it('reloads state before transitions, sends the existing RPC arguments, and accepts void success', async () => {
    const invalid = setup({ status: 'EN_DISENO' });
    const request = mapInternalDesignRequest(queueRow)!;
    expect(await source.start?.(request, { id: actorId })).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    expect(invalid.supabase.rpc).not.toHaveBeenCalledWith('design_start_internal_request', expect.anything());
    const valid = setup();
    expect(await source.start?.(request, { id: actorId })).toEqual({ ok: true, value: undefined });
    expect(valid.supabase.rpc).toHaveBeenCalledWith('design_start_internal_request', { p_pendiente_id: requestId });
    const rpcError = setup({ rpcError: 'design_start_internal_request' });
    expect(await source.start?.(request, { id: actorId })).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    expect(rpcError.supabase.rpc).toHaveBeenCalledWith('design_start_internal_request', { p_pendiente_id: requestId });
  });

  it('requires a persisted complete upload from the current Design cycle for delivery', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const noCurrentUpload = setup({ status: 'EN_DISENO' });
    expect(await source.deliverEligibility?.(request, { id: actorId })).toMatchObject({ ok: true, value: { eligible: false } });
    expect(noCurrentUpload.admin.from).toHaveBeenCalledWith('pendiente_drive_uploads');
    expect(noCurrentUpload.query.gt).toHaveBeenCalledWith('created_at', detailRow.diseno_iniciado_en);
    expect(noCurrentUpload.query.gt).toHaveBeenCalledWith('completed_at', detailRow.diseno_iniciado_en);
    expect(listDriveFolderFiles).not.toHaveBeenCalled();
    setup({ status: 'EN_DISENO', eligibleUpload: true });
    expect(await source.deliverEligibility?.(request, { id: actorId })).toMatchObject({ ok: true, value: { eligible: true } });
  });

  it('reserves, finalizes, resumes and cancels only authenticated actor-owned uploads', async () => {
    const { admin, query } = setup({ status: 'EN_DISENO' });
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const reserved = await source.uploads?.reserveUpload('DELIVERABLE', request, { id: actorId }, { fileName: 'pieza.pdf', size: 15 });
    expect(reserved).toMatchObject({ ok: true, value: { transfer: { url: upload.session_uri } } });
    expect(admin.rpc).toHaveBeenCalledWith('reserve_pendiente_deliverable_upload', expect.objectContaining({ p_actor_id: actorId, p_pendiente_id: requestId }));
    expect(await source.uploads?.finalizeUpload('DELIVERABLE', request, { id: actorId }, { uploadId })).toMatchObject({ ok: true, value: { id: 'drive-file' } });
    expect(query.eq).toHaveBeenCalledWith('actor_id', actorId);
    expect(await source.uploads?.resumeUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toMatchObject({ ok: true, value: { transfer: { url: upload.session_uri } } });
    expect(await source.uploads?.cancelUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toEqual({ ok: true, value: undefined });
    const denied = setup({ denied: ['design.internal.upload'] });
    expect(await source.uploads?.resumeUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(denied.admin.from).not.toHaveBeenCalled();
  });

  it('uses the atomic finalizer and treats an empty result or RPC error as a conflict', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const empty = setup({ status: 'EN_DISENO', finalizedIds: [] });
    expect(await source.uploads?.finalizeUpload('DELIVERABLE', request, { id: actorId }, { uploadId })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(empty.admin.rpc).toHaveBeenCalledWith('finalize_pendiente_deliverable_upload', {
      p_upload_id: uploadId, p_pendiente_id: requestId, p_actor_id: actorId, p_drive_file_id: 'drive-file', p_drive_created_at: '2026-12-04T10:00:00Z',
    });
    expect(empty.query.update).not.toHaveBeenCalled();

    const failed = setup({ status: 'EN_DISENO', adminRpcError: 'finalize_pendiente_deliverable_upload' });
    expect(await source.uploads?.finalizeUpload('DELIVERABLE', request, { id: actorId }, { uploadId })).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    expect(failed.query.update).not.toHaveBeenCalled();
  });

  it('rejects expired, cancelled, foreign-actor and foreign-request reservations before Drive finalization', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    for (const uploadRow of [
      { expires_at: '2000-01-01T00:00:00Z' }, { status: 'CANCELLED' },
      { actor_id: '00000000-0000-4000-8000-000000000099' },
      { pendiente_id: '00000000-0000-4000-8000-000000000099' },
    ]) {
      const { admin, query } = setup({ status: 'EN_DISENO', uploadRow });
      const result = await source.uploads?.finalizeUpload('DELIVERABLE', request, { id: actorId }, { uploadId });
      expect(result?.ok).toBe(false);
      expect(findDriveUploadedFile).not.toHaveBeenCalled();
      expect(admin.rpc).not.toHaveBeenCalledWith('finalize_pendiente_deliverable_upload', expect.anything());
      expect(query.update).not.toHaveBeenCalled();
    }
  });

  it('keeps cancellation pending when Drive revoke fails and retries the same session safely', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const first = setup({ status: 'EN_DISENO' });
    jest.mocked(revokeDriveResumableSession).mockResolvedValueOnce(false);
    expect(await source.uploads?.cancelUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(first.admin.rpc).toHaveBeenCalledWith('begin_pendiente_deliverable_upload_cancellation', expect.objectContaining({ p_upload_id: uploadId }));
    expect(first.admin.rpc).not.toHaveBeenCalledWith('complete_pendiente_deliverable_upload_cancellation', expect.anything());

    const retry = setup({ status: 'EN_DISENO', cancellationStatus: 'CANCEL_PENDING', cancellationUri: upload.session_uri });
    expect(await source.uploads?.cancelUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toEqual({ ok: true, value: undefined });
    expect(revokeDriveResumableSession).toHaveBeenCalledWith(upload.session_uri);
    expect(retry.admin.rpc).toHaveBeenCalledWith('complete_pendiente_deliverable_upload_cancellation', expect.objectContaining({ p_upload_id: uploadId }));
  });

  it('does not complete cancellation without a URI and preserves the late URI through activation and revocation', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const noUri = setup({ status: 'EN_DISENO', uploadRow: { status: 'RESERVING' }, cancellationStatus: 'CANCEL_PENDING', cancellationUri: null });
    expect(await source.uploads?.cancelUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(noUri.admin.rpc).not.toHaveBeenCalledWith('complete_pendiente_deliverable_upload_cancellation', expect.anything());

    const late = setup({ status: 'EN_DISENO', activationStatus: 'CANCEL_PENDING', cancellationStatus: 'CANCEL_PENDING', cancellationUri: upload.session_uri });
    const result = await source.uploads?.reserveUpload('DELIVERABLE', request, { id: actorId }, { fileName: 'pieza.pdf', size: 15 });
    expect(result).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(late.admin.rpc).toHaveBeenCalledWith('activate_pendiente_deliverable_upload', expect.objectContaining({ p_session_uri: upload.session_uri }));
    expect(revokeDriveResumableSession).toHaveBeenCalledWith(upload.session_uri);
    expect(late.admin.rpc).toHaveBeenCalledWith('complete_pendiente_deliverable_upload_cancellation', expect.objectContaining({ p_upload_id: uploadId }));
  });

  it('records only a definitive session-creation failure and leaves ambiguous outcomes pending', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const definitive = setup({ status: 'EN_DISENO' });
    jest.mocked(createDriveResumableSession).mockRejectedValueOnce(new DriveSessionCreationError('Drive rejected the request', true));
    expect(await source.uploads?.reserveUpload('DELIVERABLE', request, { id: actorId }, { fileName: 'pieza.pdf', size: 15 })).toMatchObject({ ok: false });
    expect(definitive.admin.rpc).toHaveBeenCalledWith('resolve_pendiente_deliverable_session_not_created', expect.objectContaining({ p_upload_id: uploadId }));

    const ambiguous = setup({ status: 'EN_DISENO' });
    jest.mocked(createDriveResumableSession).mockRejectedValueOnce(new Error('network timeout'));
    await source.uploads?.reserveUpload('DELIVERABLE', request, { id: actorId }, { fileName: 'pieza.pdf', size: 15 });
    expect(ambiguous.admin.rpc).toHaveBeenCalledWith('begin_pendiente_deliverable_upload_cancellation', expect.anything());
    expect(ambiguous.admin.rpc).not.toHaveBeenCalledWith('resolve_pendiente_deliverable_session_not_created', expect.anything());
  });

  it('allows the owner to retry CANCEL_PENDING cleanup after delivery', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'ENTREGADO' })!;
    const delivered = setup({ status: 'ENTREGADO', uploadRow: { status: 'CANCEL_PENDING' }, cancellationStatus: 'CANCEL_PENDING', cancellationUri: upload.session_uri });
    expect(await source.uploads?.cancelUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toEqual({ ok: true, value: undefined });
    expect(delivered.admin.rpc).toHaveBeenCalledWith('complete_pendiente_deliverable_upload_cancellation', expect.anything());
  });

  it('rejects a previous-cycle reservation and a Drive file created before the current cycle', async () => {
    const request = mapInternalDesignRequest({ ...detailRow, diseno_estatus: 'EN_DISENO' })!;
    const oldReservation = setup({ status: 'EN_DISENO', uploadRow: { created_at: '2026-12-01T09:00:00Z' } });
    expect(await source.uploads?.resumeUpload?.('DELIVERABLE', request, { id: actorId }, uploadId)).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    expect(oldReservation.admin.from).toHaveBeenCalledWith('pendiente_drive_uploads');
    jest.mocked(findDriveUploadedFile).mockResolvedValueOnce({ id: 'drive-old', name: 'pieza.pdf', mimeType: 'application/pdf', size: 15, createdTime: '2026-12-01T11:00:00Z', webViewLink: null, thumbnailLink: null });
    const oldFile = setup({ status: 'EN_DISENO' });
    expect(await source.uploads?.finalizeUpload('DELIVERABLE', request, { id: actorId }, { uploadId })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(oldFile.admin.rpc).not.toHaveBeenCalledWith('finalize_pendiente_deliverable_upload', expect.anything());
  });

  it('lists completed files and pending upload metadata without leaking the session URI', async () => {
    const { query } = setup({ status: 'EN_DISENO' });
    jest.mocked(listDriveFolderFiles).mockResolvedValueOnce([{ id: 'drive-file', name: 'brief.pdf', mimeType: 'application/pdf', size: 15, createdTime: '', webViewLink: null, thumbnailLink: null }]);
    const listed = await source.uploads?.listFiles?.('BRIEF', mapInternalDesignRequest(detailRow)!, { id: actorId });
    expect(listed).toMatchObject({ ok: true, value: [{ kind: 'BRIEF', fileName: 'brief.pdf' }] });
    const result = await source.uploads?.listPendingUploads?.('DELIVERABLE', mapInternalDesignRequest(detailRow)!, { id: actorId });
    expect(result).toMatchObject({ ok: true, value: [] });
    expect(query.select).toHaveBeenLastCalledWith('id,file_name,mime_type,file_size,status,expires_at');
    expect(JSON.stringify(result)).not.toContain(upload.session_uri);
  });
});
