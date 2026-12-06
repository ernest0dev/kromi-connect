'use server';

import { revalidatePath } from 'next/cache';
import { authorizeAction } from '@/lib/auth/dal';
import { getDriveFileRule } from '@/lib/driveFileRules';
import { internalDesignSource, resolveInternalUploadRequestId } from '@/modules/internal/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PATH = '/design/internal';

async function actorFor(permission: 'design.internal.read' | 'design.internal.start' | 'design.internal.upload' | 'design.internal.deliver') {
  const access = await authorizeAction(permission);
  return access.error || !access.context ? { error: access.error || 'Inicia sesión para continuar.' } as const : { actor: { id: access.context.user.id } } as const;
}

function errorOf(result: { ok: false; error: { message: string } }) { return result.error.message; }

export async function startInternalDesignWorkAction(id: string) {
  if (!UUID.test(id)) return { success: false as const, error: 'Identificador inválido.' };
  const auth = await actorFor('design.internal.start'); if ('error' in auth) return { success: false as const, error: auth.error };
  const detail = await internalDesignSource.getDetail(id, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.start?.(detail.value, auth.actor);
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo iniciar la solicitud.' };
  revalidatePath(PATH); revalidatePath(`${PATH}/${id}`); return { success: true as const };
}

export async function reopenInternalDesignWorkAction(id: string) {
  if (!UUID.test(id)) return { success: false as const, error: 'Identificador inválido.' };
  const auth = await actorFor('design.internal.start'); if ('error' in auth) return { success: false as const, error: auth.error };
  const detail = await internalDesignSource.getDetail(id, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.reopen?.(detail.value, auth.actor);
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo reabrir la solicitud.' };
  revalidatePath(PATH); revalidatePath(`${PATH}/${id}`); revalidatePath('/internal/pendientes'); return { success: true as const };
}

export async function requestInternalDesignCorrectionAction(id: string, reason: string) {
  const access = await authorizeAction('internal.store-tasks.status.update');
  if (access.error || !access.context) return { success: false as const, error: access.error || 'No tienes permiso.' };
  if (!UUID.test(id) || reason.trim().length < 1 || reason.trim().length > 500) return { success: false as const, error: 'Describe la corrección (hasta 500 caracteres).' };
  const { error } = await access.context.supabase.rpc('request_pendiente_design_correction', { p_pendiente_id: id, p_reason: reason.trim() });
  if (error) return { success: false as const, error: error.message };
  revalidatePath(PATH); revalidatePath(`${PATH}/${id}`); revalidatePath('/internal/pendientes'); revalidatePath('/design/publications'); return { success: true as const };
}

export async function getInternalDesignFilesAction(id: string) {
  if (!UUID.test(id)) return { success: false as const, error: 'Identificador inválido.' };
  const auth = await actorFor('design.internal.read'); if ('error' in auth) return { success: false as const, error: auth.error };
  const detail = await internalDesignSource.getDetail(id, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const [brief, deliverables] = await Promise.all([
    internalDesignSource.uploads?.listFiles?.('BRIEF', detail.value, auth.actor),
    internalDesignSource.uploads?.listFiles?.('DELIVERABLE', detail.value, auth.actor),
  ]);
  if (!brief || !brief.ok) return { success: false as const, error: brief ? errorOf(brief) : 'No se pudieron consultar los briefs.' };
  if (!deliverables || !deliverables.ok) return { success: false as const, error: deliverables ? errorOf(deliverables) : 'No se pudieron consultar los entregables.' };
  const pendingAuth = await actorFor('design.internal.upload');
  let pendingUploads: { id: string; name: string; mimeType: string; size: number; expiresAt: string | null; status: string }[] = [];
  if (!('error' in pendingAuth)) {
    const pending = await internalDesignSource.uploads?.listPendingUploads?.('DELIVERABLE', detail.value, pendingAuth.actor);
    if (!pending?.ok) return { success: false as const, error: pending ? errorOf(pending) : 'No se pudieron consultar las cargas.' };
    pendingUploads = pending.value.filter((item) => item.status === 'UPLOADING' || item.status === 'CANCEL_PENDING').map((item) => ({ id: item.id, name: item.fileName, mimeType: item.mimeType, size: item.size, expiresAt: item.expiresAt, status: item.status }));
  }
  const legacy = (files: readonly { id: string; fileName: string; mimeType: string | null; size: number | null; url: string | null; createdAt: string | null }[]) => files.map((file) => ({ id: file.id, name: file.fileName, mimeType: file.mimeType ?? '', size: file.size ?? 0, webViewLink: file.url, createdTime: file.createdAt ?? undefined }));
  return { success: true as const, briefFiles: legacy(brief.value), deliverableFiles: legacy(deliverables.value), pendingUploads };
}

export async function startInternalDeliverableUploadAction(input: { id: string; name: string; mimeType: string; size: number }) {
  if (!input || !UUID.test(input.id)) return { success: false as const, error: 'Identificador inválido.' };
  const auth = await actorFor('design.internal.upload'); if ('error' in auth) return { success: false as const, error: auth.error };
  const detail = await internalDesignSource.getDetail(input.id, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const rule = getDriveFileRule('ENTREGABLES', input.name);
  if (!rule || input.mimeType !== rule.mimeType || !Number.isSafeInteger(input.size)) return { success: false as const, error: 'Formato o tamaño de entregable no permitido.' };
  const reserved = await internalDesignSource.uploads?.reserveUpload('DELIVERABLE', detail.value, auth.actor, { fileName: input.name, mimeType: input.mimeType, size: input.size });
  if (!reserved?.ok) return { success: false as const, error: reserved ? errorOf(reserved) : 'No se pudo iniciar la carga.' };
  return { success: true as const, uploadId: reserved.value.uploadId, sessionUri: reserved.value.transfer.url, mimeType: reserved.value.mimeType };
}

export async function finishInternalDeliverableUploadAction(uploadId: string) {
  if (!UUID.test(uploadId)) return { success: false as const, error: 'Carga inválida.' };
  const auth = await actorFor('design.internal.upload'); if ('error' in auth) return { success: false as const, error: auth.error };
  const owner = await resolveInternalUploadRequestId(uploadId, auth.actor);
  if (!owner.ok) return { success: false as const, error: errorOf(owner) };
  const detail = await internalDesignSource.getDetail(owner.value, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.uploads?.finalizeUpload('DELIVERABLE', detail.value, auth.actor, { uploadId });
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo confirmar la carga.' };
  revalidatePath(`${PATH}/${owner.value}`); return { success: true as const };
}

export async function resumeInternalDeliverableUploadAction(uploadId: string) {
  if (!UUID.test(uploadId)) return { success: false as const, error: 'Carga inválida.' };
  const auth = await actorFor('design.internal.upload'); if ('error' in auth) return { success: false as const, error: auth.error };
  const owner = await resolveInternalUploadRequestId(uploadId, auth.actor);
  if (!owner.ok) return { success: false as const, error: errorOf(owner) };
  const detail = await internalDesignSource.getDetail(owner.value, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.uploads?.resumeUpload?.('DELIVERABLE', detail.value, auth.actor, uploadId);
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo reanudar la carga.' };
  return { success: true as const, data: { sessionUri: result.value.transfer.url, name: result.value.fileName, mimeType: result.value.mimeType, size: result.value.size } };
}

export async function cancelInternalDeliverableUploadAction(uploadId: string) {
  if (!UUID.test(uploadId)) return { success: false as const, error: 'Carga inválida.' };
  const auth = await actorFor('design.internal.upload'); if ('error' in auth) return { success: false as const, error: auth.error };
  const owner = await resolveInternalUploadRequestId(uploadId, auth.actor);
  if (!owner.ok) return { success: false as const, error: errorOf(owner) };
  const detail = await internalDesignSource.getDetail(owner.value, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.uploads?.cancelUpload?.('DELIVERABLE', detail.value, auth.actor, uploadId);
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo cancelar la carga.' };
  revalidatePath(`${PATH}/${owner.value}`); return { success: true as const };
}

export async function deliverInternalDesignWorkAction(id: string) {
  if (!UUID.test(id)) return { success: false as const, error: 'Identificador inválido.' };
  const auth = await actorFor('design.internal.deliver'); if ('error' in auth) return { success: false as const, error: auth.error };
  const detail = await internalDesignSource.getDetail(id, auth.actor);
  if (!detail.ok) return { success: false as const, error: errorOf(detail) };
  const result = await internalDesignSource.deliver?.(detail.value, auth.actor);
  if (!result?.ok) return { success: false as const, error: result ? errorOf(result) : 'No se pudo entregar.' };
  revalidatePath(PATH); revalidatePath(`${PATH}/${id}`); revalidatePath('/internal/pendientes'); return { success: true as const };
}
