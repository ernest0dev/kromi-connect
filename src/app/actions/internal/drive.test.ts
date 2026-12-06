jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth/dal', () => ({ authorizeAction: jest.fn() }));
jest.mock('@/lib/supabaseClient', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/googleDrive', () => ({
  createPublicacionDriveFolder: jest.fn(), createDriveResumableSession: jest.fn(), ensurePublicacionDriveFolders: jest.fn(),
  findDriveUploadedFile: jest.fn(), listDriveFolderFiles: jest.fn(), countDriveFolderFiles: jest.fn(),
  revokeDriveResumableSession: jest.fn(),
}));

import { authorizeAction } from '@/lib/auth/dal';
import { countDriveFolderFiles, createDriveResumableSession, ensurePublicacionDriveFolders, findDriveUploadedFile, revokeDriveResumableSession } from '@/lib/googleDrive';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import { finishInternalBriefUploadAction, retryInternalBriefUploadCancellationAction, startInternalBriefUploadAction } from './drive';

const taskId = '00000000-0000-4000-8000-000000000101';
const uploadId = '00000000-0000-4000-8000-000000000102';
const actorId = '00000000-0000-4000-8000-000000000103';

beforeEach(() => jest.clearAllMocks());

function setup(denied = false, rpcOverrides: Record<string, { data: unknown; error: unknown }> = {}, uploadOverrides: Record<string, unknown> = {}) {
  const task = { id: taskId, titulo: 'Brief', sede_id: 'store', creado_por: actorId, instrucciones_diseno: 'Instructions', drive_folder_id: 'root', drive_folder_url: null, drive_brief_folder_id: 'brief', drive_deliverables_folder_id: 'deliverables', drive_brief_file_count: 0 };
  const upload = { id: uploadId, pendiente_id: taskId, actor_id: actorId, carpeta: 'BRIEF', file_name: 'brief.pdf', mime_type: 'application/pdf', file_size: 12, status: 'CANCEL_PENDING', session_uri: 'https://www.googleapis.com/upload/drive/brief-session', expires_at: '2099-01-01T00:00:00Z', ...uploadOverrides };
  const events: string[] = [];
  const server = { from: jest.fn((table: string) => {
    const query: Record<string, jest.Mock> = {};
    for (const method of ['select', 'update', 'eq']) query[method] = jest.fn(() => query);
    query.maybeSingle = jest.fn(async () => ({ data: table === 'pendientes_tienda' ? task : upload, error: null }));
    query.then = jest.fn((resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve, reject));
    return query;
  }), rpc: jest.fn(async (name: string) => {
    events.push(`rpc:${name}`);
    return rpcOverrides[name] ?? ({ data: name === 'reserve_pendiente_brief_upload' ? uploadId : ['activate_pendiente_brief_upload', 'finalize_pendiente_brief_upload', 'complete_pendiente_brief_upload_cancellation'].includes(name) ? [uploadId] : name === 'begin_pendiente_brief_upload_cancellation' ? [{ id: uploadId, status: 'CANCEL_PENDING', session_uri: 'https://www.googleapis.com/upload/drive/brief-session' }] : null, error: null });
  }) };
  jest.mocked(getSupabaseAdmin).mockImplementation(() => server as never);
  jest.mocked(authorizeAction).mockImplementation(async () => denied
    ? { context: null, error: 'No tienes permiso.' }
    : { context: { user: { id: actorId }, supabase: { from: server.from } } as never, error: null });
  jest.mocked(ensurePublicacionDriveFolders).mockResolvedValue({ brief: { id: 'brief', url: null }, deliverables: { id: 'deliverables', url: null } });
  jest.mocked(countDriveFolderFiles).mockResolvedValue(1);
  jest.mocked(createDriveResumableSession).mockResolvedValue('https://www.googleapis.com/upload/drive/brief-session');
  jest.mocked(findDriveUploadedFile).mockResolvedValue({ id: 'drive-file', name: 'brief.pdf', mimeType: 'application/pdf', size: 12, createdTime: '2026-11-30T10:00:00Z', webViewLink: null, thumbnailLink: null });
  jest.mocked(revokeDriveResumableSession).mockImplementation(async () => {
    events.push('drive:revoke');
    return true;
  });
  return { ...server, events };
}

it('uses atomic RPCs for requester brief activation and finalization', async () => {
  const server = setup();
  expect(await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 })).toMatchObject({ success: true, uploadId });
  expect(server.rpc).toHaveBeenCalledWith('activate_pendiente_brief_upload', expect.objectContaining({ p_upload_id: uploadId, p_actor_id: actorId }));
  expect(await finishInternalBriefUploadAction(uploadId)).toEqual({ success: true });
  expect(server.rpc).toHaveBeenCalledWith('finalize_pendiente_brief_upload', expect.objectContaining({ p_upload_id: uploadId, p_actor_id: actorId, p_drive_file_id: 'drive-file' }));
  for (const call of server.from.mock.results) expect(call.value.update).not.toHaveBeenCalledWith(expect.objectContaining({ status: expect.any(String) }));
});

it('persists and revokes a session when brief activation returns no row', async () => {
  const server = setup(false, { activate_pendiente_brief_upload: { data: [], error: null } });
  const result = await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 });
  expect(result).toMatchObject({ success: false });
  expect(server.rpc).toHaveBeenCalledWith('begin_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId, p_session_uri: 'https://www.googleapis.com/upload/drive/brief-session' }));
  expect(revokeDriveResumableSession).toHaveBeenCalledWith('https://www.googleapis.com/upload/drive/brief-session');
  expect(server.rpc).toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId }));
});

it('resolves a brief activation RPC error through the internal cancellation protocol', async () => {
  const server = setup(false, { activate_pendiente_brief_upload: { data: null, error: { message: 'temporary activation error' } } });
  const result = await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 });
  expect(result).toMatchObject({ success: false });
  expect(server.rpc).toHaveBeenCalledWith('begin_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId }));
  expect(revokeDriveResumableSession).toHaveBeenCalledWith('https://www.googleapis.com/upload/drive/brief-session');
});

it('keeps a failed revocation pending and exposes only the retry id', async () => {
  const server = setup(false, { activate_pendiente_brief_upload: { data: [], error: null } });
  jest.mocked(revokeDriveResumableSession).mockResolvedValue(false);
  const result = await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 });
  expect(result).toMatchObject({ success: false, uploadId });
  expect(server.rpc).not.toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.anything());
});

it('keeps the URI in the authorized client flow when persistence and immediate revocation both fail', async () => {
  setup(false, {
    activate_pendiente_brief_upload: { data: [], error: null },
    begin_pendiente_brief_upload_cancellation: { data: null, error: { message: 'temporary database error' } },
  });
  jest.mocked(revokeDriveResumableSession).mockResolvedValue(false);
  const result = await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 });
  expect(result).toMatchObject({ success: false, uploadId, recoverySessionUri: 'https://www.googleapis.com/upload/drive/brief-session' });

  const retryServer = setup();
  expect(await retryInternalBriefUploadCancellationAction(uploadId, 'https://www.googleapis.com/upload/drive/brief-session')).toEqual({ success: true });
  expect(retryServer.rpc).toHaveBeenCalledWith('begin_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId, p_session_uri: 'https://www.googleapis.com/upload/drive/brief-session' }));
});

it('does not revoke Drive when begin cancellation rejects ownership', async () => {
  const { events, ...server } = setup(false, {
    begin_pendiente_brief_upload_cancellation: { data: null, error: { message: 'not owner' } },
  });
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(events).toEqual(['rpc:begin_pendiente_brief_upload_cancellation']);
  expect(revokeDriveResumableSession).not.toHaveBeenCalled();
  expect(server.rpc).not.toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.anything());
});

it('does not revoke Drive when begin cancellation does not confirm CANCEL_PENDING', async () => {
  const { events } = setup(false, {
    begin_pendiente_brief_upload_cancellation: { data: [{ id: uploadId, status: 'UPLOADING', session_uri: 'https://www.googleapis.com/upload/drive/brief-session' }], error: null },
  });
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(events).toEqual(['rpc:begin_pendiente_brief_upload_cancellation']);
  expect(revokeDriveResumableSession).not.toHaveBeenCalled();
});

it('does not revoke Drive when begin cancellation returns a different URI', async () => {
  const { events } = setup(false, {
    begin_pendiente_brief_upload_cancellation: { data: [{ id: uploadId, status: 'CANCEL_PENDING', session_uri: 'https://www.googleapis.com/upload/drive/other-session' }], error: null },
  });
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(events).toEqual(['rpc:begin_pendiente_brief_upload_cancellation']);
  expect(revokeDriveResumableSession).not.toHaveBeenCalled();
});

it('revokes Drive only after begin confirms the persisted cancellation URI', async () => {
  const { events, ...server } = setup();
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toEqual({ success: true });
  expect(events).toEqual([
    'rpc:begin_pendiente_brief_upload_cancellation',
    'drive:revoke',
    'rpc:complete_pendiente_brief_upload_cancellation',
  ]);
  expect(authorizeAction).toHaveBeenCalledWith('internal.store-tasks.update');
  expect(server.rpc).toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId }));
});

it('does not complete cancellation when Drive revocation fails', async () => {
  const { events, ...server } = setup();
  jest.mocked(revokeDriveResumableSession).mockImplementation(async () => {
    events.push('drive:revoke');
    return false;
  });
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(events).toEqual(['rpc:begin_pendiente_brief_upload_cancellation', 'drive:revoke']);
  expect(server.rpc).not.toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.anything());
});

it('does not revoke Drive when the pending row is not CANCEL_PENDING', async () => {
  const { events } = setup(false, {}, { status: 'UPLOADING' });
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(events).toEqual([]);
  expect(revokeDriveResumableSession).not.toHaveBeenCalled();
});

it('retries brief cleanup only after internal update authorization', async () => {
  const server = setup();
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toEqual({ success: true });
  expect(authorizeAction).toHaveBeenCalledWith('internal.store-tasks.update');
  expect(server.rpc).toHaveBeenCalledWith('complete_pendiente_brief_upload_cancellation', expect.objectContaining({ p_actor_id: actorId }));
  jest.clearAllMocks();
  setup(true);
  expect(await retryInternalBriefUploadCancellationAction(uploadId)).toMatchObject({ success: false });
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});

it('authorizes before reading upload rows with Service Role', async () => {
  setup(true);
  expect(await finishInternalBriefUploadAction(uploadId)).toMatchObject({ success: false });
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});
