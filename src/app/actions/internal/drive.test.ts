jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth/dal', () => ({ authorizeAction: jest.fn() }));
jest.mock('@/lib/supabaseClient', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/googleDrive', () => ({
  createPublicacionDriveFolder: jest.fn(), createDriveResumableSession: jest.fn(), ensurePublicacionDriveFolders: jest.fn(),
  findDriveUploadedFile: jest.fn(), listDriveFolderFiles: jest.fn(), countDriveFolderFiles: jest.fn(),
}));

import { authorizeAction } from '@/lib/auth/dal';
import { countDriveFolderFiles, createDriveResumableSession, ensurePublicacionDriveFolders, findDriveUploadedFile } from '@/lib/googleDrive';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import { finishInternalBriefUploadAction, startInternalBriefUploadAction } from './drive';

const taskId = '00000000-0000-4000-8000-000000000101';
const uploadId = '00000000-0000-4000-8000-000000000102';
const actorId = '00000000-0000-4000-8000-000000000103';

beforeEach(() => jest.clearAllMocks());

function setup(denied = false) {
  const task = { id: taskId, titulo: 'Brief', sede_id: 'store', creado_por: actorId, instrucciones_diseno: 'Instructions', drive_folder_id: 'root', drive_folder_url: null, drive_brief_folder_id: 'brief', drive_deliverables_folder_id: 'deliverables', drive_brief_file_count: 0 };
  const upload = { id: uploadId, pendiente_id: taskId, actor_id: actorId, carpeta: 'BRIEF', file_name: 'brief.pdf', mime_type: 'application/pdf', file_size: 12, status: 'UPLOADING', expires_at: '2099-01-01T00:00:00Z' };
  const server = { from: jest.fn((table: string) => {
    const query: Record<string, jest.Mock> = {};
    for (const method of ['select', 'update', 'eq']) query[method] = jest.fn(() => query);
    query.maybeSingle = jest.fn(async () => ({ data: table === 'pendientes_tienda' ? task : upload, error: null }));
    query.then = jest.fn((resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve, reject));
    return query;
  }), rpc: jest.fn(async (name: string) => ({ data: name === 'reserve_pendiente_brief_upload' ? uploadId : ['activate_pendiente_brief_upload', 'finalize_pendiente_brief_upload'].includes(name) ? [uploadId] : null, error: null })) };
  jest.mocked(getSupabaseAdmin).mockImplementation(() => server as never);
  jest.mocked(authorizeAction).mockImplementation(async () => denied
    ? { context: null, error: 'No tienes permiso.' }
    : { context: { user: { id: actorId }, supabase: { from: server.from } } as never, error: null });
  jest.mocked(ensurePublicacionDriveFolders).mockResolvedValue({ brief: { id: 'brief', url: null }, deliverables: { id: 'deliverables', url: null } });
  jest.mocked(countDriveFolderFiles).mockResolvedValue(1);
  jest.mocked(createDriveResumableSession).mockResolvedValue('https://www.googleapis.com/upload/drive/brief-session');
  jest.mocked(findDriveUploadedFile).mockResolvedValue({ id: 'drive-file', name: 'brief.pdf', mimeType: 'application/pdf', size: 12, createdTime: '2026-11-30T10:00:00Z', webViewLink: null, thumbnailLink: null });
  return server;
}

it('uses atomic RPCs for requester brief activation and finalization', async () => {
  const server = setup();
  expect(await startInternalBriefUploadAction({ taskId, name: 'brief.pdf', mimeType: 'application/pdf', size: 12 })).toMatchObject({ success: true, uploadId });
  expect(server.rpc).toHaveBeenCalledWith('activate_pendiente_brief_upload', expect.objectContaining({ p_upload_id: uploadId, p_actor_id: actorId }));
  expect(await finishInternalBriefUploadAction(uploadId)).toEqual({ success: true });
  expect(server.rpc).toHaveBeenCalledWith('finalize_pendiente_brief_upload', expect.objectContaining({ p_upload_id: uploadId, p_actor_id: actorId, p_drive_file_id: 'drive-file' }));
  for (const call of server.from.mock.results) expect(call.value.update).not.toHaveBeenCalledWith(expect.objectContaining({ status: expect.any(String) }));
});

it('authorizes before reading upload rows with Service Role', async () => {
  setup(true);
  expect(await finishInternalBriefUploadAction(uploadId)).toMatchObject({ success: false });
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});
