jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth/dal', () => ({ authorizeAction: jest.fn() }));
jest.mock('@/lib/driveFileRules', () => ({ getDriveFileRule: jest.fn(() => ({ mimeType: 'application/pdf', maxBytes: 500_000_000 })) }));
jest.mock('@/modules/internal/server', () => ({
  internalDesignSource: {
    getDetail: jest.fn(), start: jest.fn(), reopen: jest.fn(), deliver: jest.fn(),
    uploads: { reserveUpload: jest.fn(), finalizeUpload: jest.fn(), resumeUpload: jest.fn(), cancelUpload: jest.fn(), listFiles: jest.fn(), listPendingUploads: jest.fn() },
  },
  resolveInternalUploadRequestId: jest.fn(),
}));

import { authorizeAction } from '@/lib/auth/dal';
import { internalDesignSource, resolveInternalUploadRequestId } from '@/modules/internal/server';
import {
  cancelInternalDeliverableUploadAction, deliverInternalDesignWorkAction, finishInternalDeliverableUploadAction,
  getInternalDesignFilesAction, reopenInternalDesignWorkAction, requestInternalDesignCorrectionAction,
  resumeInternalDeliverableUploadAction, startInternalDeliverableUploadAction, startInternalDesignWorkAction,
} from './design-work';

const requestId = '00000000-0000-4000-8000-000000000002';
const uploadId = '00000000-0000-4000-8000-000000000003';
const actor = { id: '00000000-0000-4000-8000-000000000001' };
const request = { id: `INTERNAL:${requestId}`, source: 'INTERNAL' as const, sourceRecordId: requestId } as never;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(authorizeAction).mockResolvedValue({ context: { user: actor, supabase: { rpc: jest.fn().mockResolvedValue({ data: null, error: null }) } } as never, error: null });
  jest.mocked(internalDesignSource.getDetail).mockResolvedValue({ ok: true, value: request } as never);
  jest.mocked(internalDesignSource.start!).mockResolvedValue({ ok: true, value: undefined } as never);
  jest.mocked(internalDesignSource.reopen!).mockResolvedValue({ ok: true, value: undefined } as never);
  jest.mocked(internalDesignSource.deliver!).mockResolvedValue({ ok: true, value: undefined } as never);
  jest.mocked(internalDesignSource.uploads!.reserveUpload!).mockResolvedValue({ ok: true, value: { uploadId, fileName: 'a.pdf', mimeType: 'application/pdf', size: 12, transfer: { url: 'https://www.googleapis.com/upload/drive/session', resumable: true, expiresAt: null } } } as never);
  jest.mocked(internalDesignSource.uploads!.finalizeUpload!).mockResolvedValue({ ok: true, value: {} } as never);
  jest.mocked(internalDesignSource.uploads!.resumeUpload!).mockResolvedValue({ ok: true, value: { uploadId, fileName: 'a.pdf', mimeType: 'application/pdf', size: 12, transfer: { url: 'https://www.googleapis.com/upload/drive/session', resumable: true, expiresAt: null } } } as never);
  jest.mocked(internalDesignSource.uploads!.cancelUpload!).mockResolvedValue({ ok: true, value: undefined } as never);
  jest.mocked(internalDesignSource.uploads!.listFiles!).mockResolvedValue({ ok: true, value: [] } as never);
  jest.mocked(internalDesignSource.uploads!.listPendingUploads!).mockResolvedValue({ ok: true, value: [] } as never);
  jest.mocked(resolveInternalUploadRequestId).mockResolvedValue({ ok: true, value: requestId } as never);
});

it('preserves the existing transition action signatures and routes transitions through the adapter', async () => {
  expect(await startInternalDesignWorkAction(requestId)).toEqual({ success: true });
  expect(await reopenInternalDesignWorkAction(requestId)).toEqual({ success: true });
  expect(await deliverInternalDesignWorkAction(requestId)).toEqual({ success: true });
  expect(internalDesignSource.start!).toHaveBeenCalledWith(request, actor);
  expect(internalDesignSource.reopen!).toHaveBeenCalledWith(request, actor);
  expect(internalDesignSource.deliver!).toHaveBeenCalledWith(request, actor);
});

it('routes upload, completion, resume, cancellation and file reads through the adapter', async () => {
  expect(await startInternalDeliverableUploadAction({ id: requestId, name: 'a.pdf', mimeType: 'application/pdf', size: 12 })).toMatchObject({ success: true, uploadId });
  expect(await finishInternalDeliverableUploadAction(uploadId)).toEqual({ success: true });
  expect(await resumeInternalDeliverableUploadAction(uploadId)).toMatchObject({ success: true, data: { sessionUri: expect.stringContaining('/upload/drive/') } });
  expect(await cancelInternalDeliverableUploadAction(uploadId)).toEqual({ success: true });
  expect(await getInternalDesignFilesAction(requestId)).toMatchObject({ success: true, briefFiles: [], deliverableFiles: [] });
  expect(internalDesignSource.uploads!.reserveUpload!).toHaveBeenCalled();
  expect(internalDesignSource.uploads!.finalizeUpload!).toHaveBeenCalled();
  expect(internalDesignSource.uploads!.resumeUpload!).toHaveBeenCalled();
  expect(internalDesignSource.uploads!.cancelUpload!).toHaveBeenCalled();
});

it('keeps the non Design correction action on its existing correction RPC', async () => {
  const result = await requestInternalDesignCorrectionAction(requestId, 'Ajustar');
  expect(result).toEqual({ success: true });
});
