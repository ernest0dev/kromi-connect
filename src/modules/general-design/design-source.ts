import 'server-only';

import {
  type DesignActor,
  type DesignHistoryEntry,
  type DesignPriority,
  type DesignRequestCapabilities,
  type DesignRequestDetailModel,
  type DesignRequestError,
  type DesignRequestListFilters,
  type DesignRequestModel,
  type DesignRequestSource,
  type Result,
} from '@/lib/design-contract';
import { authorizeAction } from '@/lib/auth/dal';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import type { Database, Json } from '@/types/database.types';

export type GeneralDesignFilters = {
  department?: readonly string[];
  designTypes?: readonly string[];
  categories?: readonly string[];
  scopes?: readonly string[];
};

type GeneralTableRow = Database['public']['Tables']['general_design_requests']['Row'];
type GeneralDesignRow = Pick<GeneralTableRow,
  | 'id' | 'title' | 'design_type' | 'design_type_other' | 'instructions' | 'categories' | 'scopes'
  | 'department' | 'required_date' | 'additional_specifications' | 'requester_id' | 'requester_role'
  | 'status' | 'designer_id' | 'created_at' | 'updated_at' | 'started_at' | 'delivered_at' | 'priority'
>;
type HistoryRow = Pick<Database['public']['Tables']['general_design_request_history']['Row'],
  'id' | 'action' | 'detail' | 'created_at' | 'actor_id'
>;
type GeneralRequest = DesignRequestModel<'GENERAL'>;
type AuthContext = NonNullable<Awaited<ReturnType<typeof authorizeAction>>['context']>;
type Permission = Parameters<typeof authorizeAction>[0];
type Authorized = { context: AuthContext; permission: Permission } | { error: Result<never> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DESIGN_READ: Permission = 'design.requests.read';
const OWN_READ: Permission = 'requests.general.read-own';
const ACTIVE_STATUSES = ['SOLICITADA', 'EN_DISENO', 'EN_CORRECCION'] as const;

function success<T>(value: T): Result<T> {
  return { ok: true, value };
}

function failure<T = never>(code: DesignRequestError['code'], message: string, sourceCode?: string): Result<T> {
  return { ok: false, error: { code, message, ...(sourceCode ? { sourceCode } : {}) } };
}

function classifyError(error: { code?: string; message?: string } | null | undefined): DesignRequestError['code'] {
  if (error?.code === '42501' || /permission|forbidden|permiso|autoriz/i.test(error?.message ?? '')) return 'FORBIDDEN';
  if (error?.code === '23505' || error?.code === '40001' || error?.code === 'PT409') return 'CONFLICT';
  if (error?.code === '22023' || error?.code === 'P0001') return 'INVALID_STATE';
  if (error?.code?.startsWith('08') || /timeout|unavailable|network|fetch|connection/i.test(error?.message ?? '')) return 'UNAVAILABLE';
  return 'SOURCE_ERROR';
}

async function authorizeAny(actor: DesignActor, permissions: readonly Permission[]): Promise<Authorized> {
  if (!actor.id) return { error: failure('FORBIDDEN', 'No se pudo identificar al actor.') };
  for (const permission of permissions) {
    const access = await authorizeAction(permission);
    if (access.context && !access.error) {
      if (access.context.user.id !== actor.id) {
        return { error: failure('FORBIDDEN', 'El actor no coincide con la sesión autenticada.') };
      }
      return { context: access.context, permission };
    }
  }
  return { error: failure('FORBIDDEN', 'No tienes permiso para consultar esta solicitud.') };
}

function normalizeStatus(value: string): GeneralRequest['status'] | null {
  switch (value) {
    case 'SOLICITADA': return 'REQUESTED';
    case 'EN_DISENO': return 'IN_PROGRESS';
    case 'EN_CORRECCION': return 'NEEDS_CHANGES';
    case 'ENTREGADA': return 'DELIVERED';
    case 'CANCELADA': return 'CANCELLED';
    default: return null;
  }
}

function normalizePriority(value: string): DesignPriority | null {
  return value === 'HIGH' || value === 'NORMAL' || value === 'LOW' ? value : null;
}

function outputsFor(row: GeneralDesignRow): GeneralRequest['requestedOutputs'] | null {
  switch (row.design_type) {
    case 'DIGITAL':
      return [{ category: 'DIGITAL', sourceFormatCode: 'DIGITAL', label: 'Digital' }];
    case 'PRINT':
      return [{ category: 'PRINT', sourceFormatCode: 'PRINT', label: 'Impreso' }];
    case 'BOTH':
      return [
        { category: 'DIGITAL', sourceFormatCode: 'DIGITAL', label: 'Digital' },
        { category: 'PRINT', sourceFormatCode: 'PRINT', label: 'Impreso' },
      ];
    case 'OTHER':
      return row.design_type_other?.trim()
        ? [{ category: 'OTHER', sourceFormatCode: 'OTHER', label: row.design_type_other }]
        : null;
    default:
      return null;
  }
}

/** Strict mapper: invalid persisted state, priority, or design type is a domain error. */
export function mapGeneralDesignRequest(row: GeneralDesignRow): Result<GeneralRequest> {
  const status = normalizeStatus(row.status);
  if (!status) return failure('SOURCE_ERROR', 'La solicitud general tiene un estado desconocido.', 'UNKNOWN_STATUS');
  const priority = normalizePriority(row.priority);
  if (!priority) return failure('SOURCE_ERROR', 'La solicitud general tiene una prioridad desconocida.', 'UNKNOWN_PRIORITY');
  const requestedOutputs = outputsFor(row);
  if (!requestedOutputs) return failure('SOURCE_ERROR', 'La solicitud general tiene un tipo de diseño no válido.', 'UNKNOWN_DESIGN_TYPE');

  return success({
    id: `GENERAL:${row.id}`,
    source: 'GENERAL',
    sourceRecordId: row.id,
    title: row.title,
    requesterId: row.requester_id,
    requestedAt: row.created_at,
    instructions: row.instructions,
    targetDate: row.required_date,
    requestedOutputs,
    status,
    sourceStatus: row.status,
    designerId: row.designer_id,
    startedAt: row.started_at,
    deliveredAt: row.delivered_at,
    priority,
    updatedAt: row.updated_at,
    sourceData: {
      designType: row.design_type,
      designTypeOther: row.design_type_other,
      department: row.department,
      categories: row.categories,
      scopes: row.scopes,
      requesterRole: row.requester_role,
      additionalSpecifications: row.additional_specifications,
    },
  });
}

function historyLabel(action: string): string {
  const labels: Readonly<Record<string, string>> = {
    CREATED: 'Solicitud creada',
    STARTED: 'Diseño iniciado',
    DELIVERED: 'Diseño entregado',
    PRIORITY_UPDATED: 'Prioridad actualizada',
    CANCELLATION_REQUESTED: 'Cancelación solicitada',
    CANCELLATION_APPROVED: 'Cancelación aprobada',
    CANCELLATION_REJECTED: 'Cancelación rechazada',
    DRIVE_UPDATED: 'Archivos actualizados',
  };
  return labels[action] ?? action;
}

function historyNote(detail: Json): string | null {
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;
  for (const key of ['note', 'reason', 'file_name', 'status', 'priority']) {
    const value = detail[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function mapHistory(row: HistoryRow): DesignHistoryEntry {
  return {
    at: row.created_at,
    label: historyLabel(row.action),
    note: historyNote(row.detail),
    actorId: row.actor_id,
  };
}

function matchesFilters(request: GeneralRequest, filters: DesignRequestListFilters<GeneralDesignFilters>): boolean {
  const search = filters.search?.trim().toLocaleLowerCase();
  const values = request.sourceData;
  if (filters.statuses?.length && !filters.statuses.includes(request.status)) return false;
  if (filters.designerId !== undefined && request.designerId !== filters.designerId) return false;
  if (filters.targetDateFrom && (!request.targetDate || request.targetDate < filters.targetDateFrom)) return false;
  if (filters.targetDateTo && (!request.targetDate || request.targetDate > filters.targetDateTo)) return false;
  if (filters.sourceSpecific?.department?.length && !filters.sourceSpecific.department.includes(values.department ?? '')) return false;
  if (filters.sourceSpecific?.designTypes?.length && !filters.sourceSpecific.designTypes.includes(values.designType)) return false;
  if (filters.sourceSpecific?.categories?.length && !filters.sourceSpecific.categories.some((item) => values.categories.includes(item))) return false;
  if (filters.sourceSpecific?.scopes?.length && !filters.sourceSpecific.scopes.some((item) => values.scopes.includes(item))) return false;
  const searchable = [request.title, request.instructions, values.department ?? '', values.designType, values.designTypeOther ?? '', ...values.categories, ...values.scopes];
  return !search || searchable.join(' ').toLocaleLowerCase().includes(search);
}

const ROW_COLUMNS = 'id,title,design_type,design_type_other,instructions,categories,scopes,department,required_date,additional_specifications,requester_id,requester_role,status,designer_id,created_at,updated_at,started_at,delivered_at,priority';

const source: DesignRequestSource<'GENERAL', GeneralDesignFilters> = {
  source: 'GENERAL',

  async list(filters, actor): Promise<Result<readonly GeneralRequest[]>> {
    const access = await authorizeAny(actor, [DESIGN_READ]);
    if ('error' in access) return access.error;

    const { data, error } = await access.context.supabase
      .from('general_design_requests')
      .select(ROW_COLUMNS)
      .in('status', [...ACTIVE_STATUSES])
      .order('required_date', { ascending: true });
    if (error) return failure(classifyError(error), 'No se pudo cargar la cola de solicitudes generales.', error.code);

    const requests: GeneralRequest[] = [];
    for (const row of data ?? []) {
      const mapped = mapGeneralDesignRequest(row);
      if (!mapped.ok) return mapped;
      if (matchesFilters(mapped.value, filters)) requests.push(mapped.value);
    }
    return success(requests);
  },

  async getDetail(id, actor): Promise<Result<DesignRequestDetailModel<'GENERAL'>>> {
    if (!UUID.test(id)) return failure('INVALID_INPUT', 'El identificador de la solicitud general no es válido.');
    const access = await authorizeAny(actor, [DESIGN_READ, OWN_READ]);
    if ('error' in access) return access.error;

    let query = access.context.supabase.from('general_design_requests').select(ROW_COLUMNS).eq('id', id);
    if (access.permission !== DESIGN_READ) query = query.eq('requester_id', actor.id);
    const { data: row, error } = await query.maybeSingle();
    if (error) return failure(classifyError(error), 'No se pudo consultar la solicitud general.', error.code);
    if (!row) return failure('NOT_FOUND', 'No se encontró la solicitud general.');

    const mapped = mapGeneralDesignRequest(row);
    if (!mapped.ok) return mapped;

    const [{ data: historyRows, error: historyError }, designerResult] = await Promise.all([
      access.context.supabase
        .from('general_design_request_history')
        .select('id,action,detail,created_at,actor_id')
        .eq('request_id', id)
        .order('created_at', { ascending: true }),
      row.designer_id
        ? getSupabaseAdmin().from('profiles').select('full_name').eq('user_id', row.designer_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (historyError) return failure(classifyError(historyError), 'No se pudo cargar el historial de la solicitud.', historyError.code);
    if (designerResult.error) return failure(classifyError(designerResult.error), 'No se pudo consultar el perfil del diseñador.', designerResult.error.code);

    return success({
      ...mapped.value,
      createdAt: row.created_at,
      designer: row.designer_id ? { id: row.designer_id, name: designerResult.data?.full_name ?? null } : null,
      usageDate: { label: 'Fecha requerida', value: row.required_date },
      copy: null,
      correction: null,
      history: (historyRows ?? []).map(mapHistory),
    });
  },

  async capabilities(request, actor): Promise<Result<DesignRequestCapabilities>> {
    if (request.source !== 'GENERAL' || !UUID.test(request.sourceRecordId)) {
      return failure('INVALID_INPUT', 'La solicitud no pertenece al origen GENERAL.');
    }
    const access = await authorizeAny(actor, [DESIGN_READ, OWN_READ]);
    if ('error' in access) return access.error;

    let query = access.context.supabase.from('general_design_requests').select('id,requester_id').eq('id', request.sourceRecordId);
    if (access.permission !== DESIGN_READ) query = query.eq('requester_id', access.context.user.id);
    const { data, error } = await query.maybeSingle();
    if (error) return failure(classifyError(error), 'No se pudo verificar el acceso a la solicitud.', error.code);
    if (!data) return failure('NOT_FOUND', 'No se encontró la solicitud general.');

    // F5.3.1 provides reads only. Operational permissions are added in F5.3.2.
    return success({ start: false, deliver: false, reopen: false, fileAccess: {}, uploads: {} });
  },
};

export default source;
