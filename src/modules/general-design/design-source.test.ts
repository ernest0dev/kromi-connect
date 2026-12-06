jest.mock('server-only', () => ({}));
jest.mock('@/lib/auth/dal', () => ({ authorizeAction: jest.fn() }));
jest.mock('@/lib/supabaseClient', () => ({ getSupabaseAdmin: jest.fn() }));

import { authorizeAction } from '@/lib/auth/dal';
import { getSupabaseAdmin } from '@/lib/supabaseClient';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  DesignRequestSourceRegistry,
  DesignRequestSourceTypeOptions,
  DesignUploadFinalizeInput,
  DesignUploadInput,
  DesignSource,
} from '@/lib/design-contract';
import type { Database } from '@/types/database.types';
import source, { mapGeneralDesignRequest } from './design-source';
import type { GeneralDesignFilters } from './design-source';

type RegistryOptions = {
  SOCIAL_MEDIA: DesignRequestSourceTypeOptions;
  EVENTS: DesignRequestSourceTypeOptions;
  INTERNAL: DesignRequestSourceTypeOptions;
  GENERAL: {
    filters: GeneralDesignFilters;
    startInput: never;
    deliverInput: never;
    reopenInput: never;
    reserveUploadInput: DesignUploadInput;
    finalizeUploadInput: DesignUploadFinalizeInput;
  };
};
type GeneralRegistryEntry = DesignRequestSourceRegistry<RegistryOptions>['GENERAL'];
const registryCompatibilityCheck: GeneralRegistryEntry = source;
void registryCompatibilityCheck;
const registeredSources: readonly DesignSource[] = ['SOCIAL_MEDIA', 'EVENTS', 'INTERNAL', 'GENERAL'];
void registeredSources;

const actorId = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000009';
const requestId = '00000000-0000-4000-8000-000000000002';

const requestRow: Database['public']['Tables']['general_design_requests']['Row'] = {
  id: requestId,
  title: 'Flyer de temporada',
  design_type: 'DIGITAL',
  design_type_other: null,
  instructions: 'Preparar una pieza promocional.',
  categories: ['Temporada'],
  scopes: ['Online'],
  department: 'Mercadeo',
  required_date: '2026-12-20',
  additional_specifications: 'Formato vertical.',
  requester_id: actorId,
  requester_role: 'social-media',
  status: 'SOLICITADA',
  designer_id: otherId,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-02T10:00:00Z',
  started_at: null,
  delivered_at: null,
  priority: 'NORMAL',
  client_submission_key: '00000000-0000-4000-8000-000000000003',
  drive_folder_id: 'private-folder-id',
  drive_folder_url: 'https://drive.google.com/drive/folders/private-folder-id',
  drive_status: 'READY',
  drive_error: null,
};

const historyRows: Database['public']['Tables']['general_design_request_history']['Row'][] = [
  {
    id: '00000000-0000-4000-8000-000000000004',
    request_id: requestId,
    actor_id: actorId,
    action: 'CREATED',
    detail: {},
    created_at: '2026-12-01T10:00:00Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    request_id: requestId,
    actor_id: otherId,
    action: 'CANCELLATION_REQUESTED',
    detail: { reason: 'Ya no se necesita.' },
    created_at: '2026-12-02T10:00:00Z',
  },
];

type AuthorizationContext = NonNullable<Awaited<ReturnType<typeof authorizeAction>>['context']>;
type MockQuery = {
  table: string;
  select: string | null;
  requesterId: string | null;
  id: string | null;
  status: string | null;
};

function makeSupabaseClient(
  requests: MockQuery[],
  respond: (query: MockQuery) => { body: unknown; status?: number },
): SupabaseClient<Database> {
  const fetcher: typeof fetch = async (input) => {
    const requestUrl = input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : input;
    const url = new URL(requestUrl);
    const query: MockQuery = {
      table: url.pathname.split('/').at(-1) ?? '',
      select: url.searchParams.get('select'),
      requesterId: url.searchParams.get('requester_id')?.replace(/^eq\./, '') ?? null,
      id: url.searchParams.get('id')?.replace(/^eq\./, '') ?? null,
      status: url.searchParams.get('status'),
    };
    requests.push(query);
    const { body, status = 200 } = respond(query);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return createClient<Database>('http://127.0.0.1:54321', 'test-anon-key', {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    global: { fetch: fetcher },
  });
}

function setup(options: {
  permissions?: readonly string[];
  identity?: string;
  ownerId?: string;
  dbError?: boolean;
  noDesigner?: boolean;
} = {}) {
  const permissions = options.permissions ?? ['design.requests.read', 'requests.general.read-own'];
  const calls: string[] = [];
  const authenticatedRequests: MockQuery[] = [];
  const adminRequests: MockQuery[] = [];
  const supabase = makeSupabaseClient(authenticatedRequests, (query) => {
    if (options.dbError) return { status: 500, body: { code: 'XX000', message: 'query failed', details: '', hint: '' } };
    if (query.table === 'general_design_requests') {
      const ownerId = options.ownerId ?? requestRow.requester_id;
      if (query.id && query.id !== requestId) return { body: [] };
      if (query.requesterId && query.requesterId !== ownerId) return { body: [] };
      if (query.select === 'id,requester_id') return { body: [{ id: requestId, requester_id: ownerId }] };
      return { body: [{ ...requestRow, requester_id: ownerId }] };
    }
    if (query.table === 'general_design_request_history') return { body: historyRows };
    return { body: [] };
  });
  const admin = makeSupabaseClient(adminRequests, (query) => {
    if (query.table !== 'profiles' || options.noDesigner) return { body: [] };
    return { body: [{ full_name: 'Diseñadora' }] };
  });

  jest.mocked(getSupabaseAdmin).mockReturnValue(admin);
  jest.mocked(authorizeAction).mockImplementation(async (permission) => {
    calls.push(permission);
    if (!permissions.includes(permission)) return { context: null, error: 'Sin permiso.' };
    const context: AuthorizationContext = {
      user: {
        id: options.identity ?? actorId,
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        created_at: '2026-12-01T10:00:00Z',
      },
      profile: { full_name: 'Solicitante', role_code: 'admin' },
      role: 'admin',
      supabase,
    };
    return {
      context,
      error: null,
    };
  });

  return { calls, authenticatedRequests, adminRequests };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('General Design source mapper', () => {
  it.each([
    ['SOLICITADA', 'REQUESTED'],
    ['EN_DISENO', 'IN_PROGRESS'],
    ['EN_CORRECCION', 'NEEDS_CHANGES'],
    ['ENTREGADA', 'DELIVERED'],
    ['CANCELADA', 'CANCELLED'],
  ] as const)('maps %s to %s', (sourceStatus, status) => {
    const mapped = mapGeneralDesignRequest({ ...requestRow, status: sourceStatus });
    expect(mapped).toMatchObject({ ok: true, value: { status, sourceStatus } });
  });

  it('rejects unknown status and priority instead of silently normalizing them', () => {
    expect(mapGeneralDesignRequest({ ...requestRow, status: 'ARCHIVADA' })).toMatchObject({
      ok: false, error: { code: 'SOURCE_ERROR', sourceCode: 'UNKNOWN_STATUS' },
    });
    expect(mapGeneralDesignRequest({ ...requestRow, priority: 'URGENT' })).toMatchObject({
      ok: false, error: { code: 'SOURCE_ERROR', sourceCode: 'UNKNOWN_PRIORITY' },
    });
  });

  it.each([
    ['DIGITAL', [{ category: 'DIGITAL', sourceFormatCode: 'DIGITAL', label: 'Digital' }]],
    ['PRINT', [{ category: 'PRINT', sourceFormatCode: 'PRINT', label: 'Impreso' }]],
    ['BOTH', [
      { category: 'DIGITAL', sourceFormatCode: 'DIGITAL', label: 'Digital' },
      { category: 'PRINT', sourceFormatCode: 'PRINT', label: 'Impreso' },
    ]],
    ['OTHER', [{ category: 'OTHER', sourceFormatCode: 'OTHER', label: 'Pendón exterior' }]],
  ] as const)('maps design type %s', (designType, requestedOutputs) => {
    const mapped = mapGeneralDesignRequest({
      ...requestRow,
      design_type: designType,
      design_type_other: designType === 'OTHER' ? 'Pendón exterior' : null,
    });
    expect(mapped).toMatchObject({ ok: true, value: { requestedOutputs } });
  });

  it('keeps source fields and distinguishes required date from creation date', () => {
    const mapped = mapGeneralDesignRequest(requestRow);
    expect(mapped).toMatchObject({ ok: true, value: {
      id: `GENERAL:${requestId}`,
      source: 'GENERAL',
      sourceRecordId: requestId,
      requestedAt: requestRow.created_at,
      targetDate: requestRow.required_date,
      updatedAt: requestRow.updated_at,
      priority: 'NORMAL',
      sourceData: {
        designType: 'DIGITAL',
        designTypeOther: null,
        department: 'Mercadeo',
        categories: ['Temporada'],
        scopes: ['Online'],
        requesterRole: 'social-media',
        additionalSpecifications: 'Formato vertical.',
      },
    } });
  });
});

describe('General Design source reads', () => {
  it('lists only active queue requests through the authenticated client and applies filters', async () => {
    const { authenticatedRequests } = setup();
    const result = await source.list({
      statuses: ['REQUESTED'],
      search: 'temporada',
      sourceSpecific: { department: ['Mercadeo'], categories: ['Temporada'] },
    }, { id: actorId });

    expect(result).toMatchObject({ ok: true, value: [{ id: `GENERAL:${requestId}` }] });
    const queueQuery = authenticatedRequests.find((query) => query.table === 'general_design_requests');
    expect(queueQuery?.select).not.toContain('drive_folder');
    expect(queueQuery?.select).toContain('additional_specifications');
    expect(queueQuery?.id).toBeNull();
    expect(queueQuery?.status).toBe('in.(SOLICITADA,EN_DISENO,EN_CORRECCION)');
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it('allows the owner to read detail and history, but does not mix cancellation rows into status', async () => {
    const { authenticatedRequests, adminRequests } = setup({ permissions: ['requests.general.read-own'] });
    const result = await source.getDetail(requestId, { id: actorId });

    expect(result).toMatchObject({ ok: true, value: {
      status: 'REQUESTED',
      sourceStatus: 'SOLICITADA',
      targetDate: requestRow.required_date,
      createdAt: requestRow.created_at,
      designer: { id: otherId, name: 'Diseñadora' },
      history: [
        { label: 'Solicitud creada', actorId },
        { label: 'Cancelación solicitada', note: 'Ya no se necesita.', actorId: otherId },
      ],
    } });
    expect(authenticatedRequests.some((query) => query.table === 'general_design_requests' && query.requesterId === actorId)).toBe(true);
    expect(adminRequests.some((query) => query.table === 'profiles')).toBe(true);
  });

  it('denies access to another owner and to an authenticated user without an explicit permission', async () => {
    setup({ permissions: ['requests.general.read-own'], ownerId: otherId });
    expect(await source.getDetail(requestId, { id: actorId })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(getSupabaseAdmin).not.toHaveBeenCalled();

    const denied = setup({ permissions: [] });
    expect(await source.list({}, { id: actorId })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(denied.authenticatedRequests).toHaveLength(0);
  });

  it('does not grant admin an implicit bypass and rejects a forged actor before database access', async () => {
    const deniedAdmin = setup({ permissions: [] });
    expect(await source.list({}, { id: actorId, roleCode: 'admin' })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(deniedAdmin.authenticatedRequests).toHaveLength(0);

    const mismatch = setup({ identity: otherId });
    expect(await source.list({}, { id: actorId })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(mismatch.authenticatedRequests).toHaveLength(0);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it('fails closed on database errors and returns read-only capabilities', async () => {
    setup({ dbError: true });
    expect(await source.list({}, { id: actorId })).toMatchObject({ ok: false, error: { code: 'SOURCE_ERROR' } });

    const valid = setup();
    const mapped = mapGeneralDesignRequest(requestRow);
    if (!mapped.ok) throw new Error('Fixture should map successfully.');
    expect(await source.capabilities(mapped.value, { id: actorId })).toEqual({ ok: true, value: {
      start: false, deliver: false, reopen: false, fileAccess: {}, uploads: {},
    } });
    expect(valid.authenticatedRequests.some((query) => query.table === 'general_design_requests')).toBe(true);
  });
});
