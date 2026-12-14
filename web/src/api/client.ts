const TOKEN_KEY = 'loomcraft_web_token';
let memoryToken = '';

export function getStoredToken(): string {
  try {
    const stored = localStorage.getItem(TOKEN_KEY) || '';
    if (stored) {
      memoryToken = stored;
      return stored;
    }
  } catch {
    // ignore storage restriction
  }
  return memoryToken;
}

export function setStoredToken(token: string): void {
  memoryToken = token || '';
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

export async function apiRequest<T = any>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    skipAuth?: boolean;
    tokenOverride?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const token = options.tokenOverride !== undefined ? options.tokenOverride : getStoredToken();
  if (!options.skipAuth && token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const resp = await fetch(url, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await resp.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }

  if (!resp.ok) {
    // Carry the status so callers can tell "rate limited, wait" from "broken",
    // plus the machine-readable `code`/`reason` so the login page can tell a
    // rotated key from a wrong password without matching on prose.
    const err = Object.assign(new Error(json?.error || `请求失败 (${resp.status})`), {
      status: resp.status,
      retryAfter: typeof json?.retry_after === 'number' ? json.retry_after : undefined,
      code: typeof json?.code === 'string' ? json.code : undefined,
      reason: typeof json?.reason === 'string' ? json.reason : undefined,
    });
    if (resp.status === 401 && !options.skipAuth && token && getStoredToken() === token) {
      setStoredToken('');
    }
    throw err;
  }

  if (json && typeof json === 'object' && 'code' in json) {
    if (json.code !== 0) {
      throw new Error(json.error || '操作失败');
    }
    return json.data as T;
  }
  return json as T;
}

/**
 * Conversation list payloads arrive already unwrapped by `apiRequest`
 * (`{ sessions, total }`). Accept the wrapped shape too, so a caller reading the
 * wrong level can never silently render an empty conversation list.
 */
export function sessionList(res: any): any[] {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.sessions)) return res.sessions;
  if (Array.isArray(res?.data?.sessions)) return res.data.sessions;
  return [];
}

export const api = {
  // Auth
  captchaConfig: () =>
    apiRequest<{
      mode: 'off' | 'slider';
      width?: number;
      height?: number;
      piece?: number;
      max_x?: number;
      tolerance?: number;
      /** Whether `POST /auth` still accepts plaintext credentials. */
      credential_encryption?: 'optional' | 'required';
    }>('/auth/captcha/config', { skipAuth: true }),
  /** Slider challenge: a background image, a piece image, and the token that pins the answer. */
  captchaChallenge: () =>
    apiRequest<{
      mode: 'slider';
      background: string;
      piece_image: string;
      piece_y: number;
      token: string;
      expires_at: number;
      width: number;
      height: number;
      piece: number;
      piece_pad: number;
      piece_image_width: number;
      piece_image_height: number;
      max_x: number;
      tolerance: number;
    }>('/auth/captcha', { skipAuth: true }),
  /**
   * Log in.
   *
   * When `envelope` is supplied the credentials travel sealed; the plaintext
   * fields are omitted entirely so a proxy log never sees them. The server
   * rejects a half-filled body rather than silently preferring one shape.
   */
  login: (
    username: string,
    password: string,
    captcha?: string,
    envelope?: { kid: string; credential: string },
  ) => {
    const body: Record<string, unknown> = envelope
      ? { kid: envelope.kid, credential: envelope.credential }
      : { username, password };
    if (captcha) body.captcha = captcha;
    return apiRequest<any>('/auth', { method: 'POST', body, skipAuth: true });
  },
  logout: () => apiRequest<any>('/auth/logout', { method: 'POST' }),
  me: (tokenOverride?: string) => apiRequest<any>('/api/auth/me', { tokenOverride }),

  // Studio
  /**
   * 工坊首屏推荐位。服务端只读模板 + 确定性种子，不调用模型，
   * 所以刷新多少次都不会多花 token；同一时段内结果稳定。
   */
  studioSuggestions: () =>
    apiRequest<{
      ok: boolean;
      slot: string;
      source: string;
      items: Array<{ kind: string; icon: string; label: string; prompt: string; tag?: string }>;
    }>('/studio/suggestions'),

  // Dashboard & System
  overview: () => apiRequest<any>('/api/admin/overview'),
  systemOverview: () => apiRequest<any>('/system/overview'),
  auditLogs: (
    params: {
      page?: number;
      pageSize?: number;
      action?: string;
      actionPrefix?: string;
      keyword?: string;
      accountId?: string;
      targetType?: string;
      startTime?: number;
      endTime?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    qs.set('page', String(params.page || 1));
    qs.set('page_size', String(params.pageSize || 20));
    if (params.action) qs.set('action', params.action);
    if (params.actionPrefix) qs.set('action_prefix', params.actionPrefix);
    if (params.keyword) qs.set('q', params.keyword);
    if (params.accountId) qs.set('account_id', params.accountId);
    if (params.targetType) qs.set('target_type', params.targetType);
    if (params.startTime) qs.set('start_time', String(params.startTime));
    if (params.endTime) qs.set('end_time', String(params.endTime));
    return apiRequest<{ items: any[]; total: number; page: number; pageSize: number; totalPages: number; actions: Array<{ action: string; count: number }> }>(
      `/api/admin/audit-logs?${qs.toString()}`,
    );
  },
  batchDeleteAuditLogs: (ids: string[]) =>
    apiRequest<{
      deleted: string[];
      skipped: Array<{ id: string; reason: 'protected' | 'not_found' }>;
      protectedCount: number;
      missingCount: number;
      traced: boolean;
    }>('/api/admin/audit-logs/batch-delete', {
      method: 'POST',
      body: { ids },
    }),
  seedDemo: () => apiRequest<any>('/api/admin/seed-demo', { method: 'POST' }),
  gameLeaderboard: (appId: string, limit = 20) =>
    apiRequest<{ items: any[]; source?: string }>(`/api/minigame/${encodeURIComponent(appId)}/sdk/leaderboard?limit=${limit}`),

  // Agents & Chat
  agents: () => apiRequest<{ agents: any[] }>('/agents'),
  listManagedAgents: (params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    return apiRequest<any>(`/api/agents?${qs.toString()}`);
  },
  getManagedAgent: (agentId: string) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}`),
  createManagedAgent: (payload: any) =>
    apiRequest<any>('/api/agents', { method: 'POST', body: payload }),
  updateManagedAgent: (agentId: string, payload: any) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}`, { method: 'PUT', body: payload }),
  deleteManagedAgent: (agentId: string) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'DELETE',
    }),
  cloneManagedAgent: (sourceAgentId: string, name?: string) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(sourceAgentId)}/clone`, {
      method: 'POST',
      body: name ? { name } : {},
    }),
  toggleAgentStudioPin: (agentId: string, pinned?: boolean) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}/studio-pin`, {
      method: 'POST',
      body: typeof pinned === 'boolean' ? { pinned } : {},
    }),
  reviewManagedAgent: (agentId: string, decision: 'approve' | 'reject' | 'takedown', note = '') =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}/review`, {
      method: 'POST',
      body: { decision, note },
    }),
  setAgentFeatured: (agentId: string, featured: boolean) =>
    apiRequest<any>(`/api/agents/${encodeURIComponent(agentId)}/featured`, {
      method: 'POST',
      body: { featured },
    }),
  agentModels: (agentId: string, sessionId?: string) =>
    apiRequest<any>(
      `/agent/models?agent_id=${encodeURIComponent(agentId)}${sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ''}`,
    ),

  // Conversations
  sessions: (agentId: string, status: 'active' | 'archived' | 'all' = 'active') =>
    apiRequest<any>(
      `/sessions?agent_id=${encodeURIComponent(agentId)}&status=${status}`,
    ),
  createSession: (payload: { agent_id: string; title?: string; project_id?: string }) =>
    apiRequest<any>('/sessions', { method: 'POST', body: payload }),
  updateSession: (
    sessionId: string,
    payload: { agent_id: string; title?: string; status?: 'active' | 'archived'; pinned?: boolean },
  ) =>
    apiRequest<any>(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: payload }),
  deleteSession: (sessionId: string, agentId: string) =>
    apiRequest<any>(
      `/sessions/${encodeURIComponent(sessionId)}?agent_id=${encodeURIComponent(agentId)}`,
      { method: 'DELETE' },
    ),
  sessionQueue: (sessionId: string, agentId: string) =>
    apiRequest<any>(
      `/sessions/${encodeURIComponent(sessionId)}/queue?agent_id=${encodeURIComponent(agentId)}`,
    ),
  /**
   * Read-only context budget of a conversation (auto-compaction state).
   * `model` previews the window of a model the user has not switched to yet.
   */
  sessionContext: (sessionId: string, agentId: string, model?: string) =>
    apiRequest<{
      session_id: string;
      agent_id: string;
      estimated_tokens: number;
      context_window: number;
      usage_ratio: number;
      threshold_ratio: number;
      checkpoint_count: number;
      last_compacted_at: number | null;
    }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/context?agent_id=${encodeURIComponent(agentId)}` +
        (model ? `&model=${encodeURIComponent(model)}` : ''),
    ),
  /**
   * In-progress execution trace of a conversation, for restoring the streaming
   * card after a page refresh / session switch. `live` is null when idle.
   */
  getSessionLiveTrace: (sessionId: string, agentId: string) =>
    apiRequest<{
      live: {
        turnId: string;
        activeStep: number;
        text: string;
        model?: string;
        thinkingLevel?: string;
        startedAt?: number;
        updatedAt?: number;
        trace: any;
      } | null;
    }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/live-trace?agent_id=${encodeURIComponent(agentId)}`,
    ),

  // Model Management
  modelsOverview: () => apiRequest<any>('/api/models/overview'),
  updateModelDefaults: (payload: { primary: string; fallbacks: string[]; thinkingDefault: string; mode?: string }) =>
    apiRequest<any>('/api/models/defaults', { method: 'PUT', body: payload }),
  createModelProvider: (payload: any) =>
    apiRequest<any>('/api/models/providers', { method: 'POST', body: payload }),
  updateModelProvider: (providerId: string, payload: any) =>
    apiRequest<any>(`/api/models/providers/${encodeURIComponent(providerId)}`, { method: 'PUT', body: payload }),
  deleteModelProvider: (providerId: string) =>
    apiRequest<any>(`/api/models/providers/${encodeURIComponent(providerId)}`, { method: 'DELETE' }),
  testModelProvider: (providerId: string, modelId?: string) =>
    apiRequest<any>(`/api/models/providers/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: modelId ? { model_id: modelId } : {},
    }),
  createModelItem: (providerId: string, payload: any) =>
    apiRequest<any>(`/api/models/providers/${encodeURIComponent(providerId)}/models`, { method: 'POST', body: payload }),
  updateModelItem: (providerId: string, modelId: string, payload: any) =>
    apiRequest<any>(
      `/api/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
      { method: 'PUT', body: payload },
    ),
  deleteModelItem: (providerId: string, modelId: string) =>
    apiRequest<any>(
      `/api/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
      { method: 'DELETE' },
    ),
  messages: (agentId: string, page = 1, pageSize = 40, sessionId?: string) =>
    apiRequest<any>(
      `/messages?agent_id=${encodeURIComponent(agentId)}&page=${page}&page_size=${pageSize}${sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ''}`,
    ),
  clearMessages: (agentId: string, sessionId?: string) =>
    apiRequest<any>(
      `/messages?agent_id=${encodeURIComponent(agentId)}${sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ''}`,
      { method: 'DELETE' },
    ),

  // Directory
  /** 授权选人用：按「登录用户名」完整匹配（昵称/前缀/模糊一律不命中），不再返回全量用户名单。 */
  directoryUsers: (keyword = '') =>
    apiRequest<{ items: any[]; keywordRequired?: boolean; minKeywordLength?: number }>(
      `/api/directory/users${keyword ? `?keyword=${encodeURIComponent(keyword)}` : ''}`,
    ),

  // Users
  listUsers: (params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, String(v)]));
    return apiRequest<any>(`/api/admin/users?${qs.toString()}`);
  },
  createUser: (payload: any) => apiRequest<any>('/api/admin/users', { method: 'POST', body: payload }),
  updateUser: (accountId: string, payload: any) =>
    apiRequest<any>(`/api/admin/users/${encodeURIComponent(accountId)}`, { method: 'PUT', body: payload }),
  resetUserPassword: (accountId: string, password: string) =>
    apiRequest<any>(`/api/admin/users/${encodeURIComponent(accountId)}/reset-password`, { method: 'POST', body: { password } }),
  deleteUser: (accountId: string) =>
    apiRequest<any>(`/api/admin/users/${encodeURIComponent(accountId)}`, { method: 'DELETE' }),

  // Roles
  listRoles: () => apiRequest<{ items: any[]; permissionCatalog: any[]; availableModels?: any[] }>('/api/admin/roles'),
  createRole: (payload: any) => apiRequest<any>('/api/admin/roles', { method: 'POST', body: payload }),
  updateRole: (roleId: string, payload: any) =>
    apiRequest<any>(`/api/admin/roles/${encodeURIComponent(roleId)}`, { method: 'PUT', body: payload }),
  deleteRole: (roleId: string) =>
    apiRequest<any>(`/api/admin/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }),
  roleResources: (roleId: string) =>
    apiRequest<any>(`/api/admin/roles/${encodeURIComponent(roleId)}/resources`),
  updateRoleMembers: (roleId: string, accountIds: string[]) =>
    apiRequest<any>(`/api/admin/roles/${encodeURIComponent(roleId)}/members`, { method: 'PUT', body: { account_ids: accountIds } }),

  // Showcase & Projects (MiniApp & MiniGame)
  showcase: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params)
        .filter(([, v]) => v !== '' && v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    );
    return apiRequest<{
      items: any[];
      total: number;
      page?: number;
      pageSize?: number;
      totalPages?: number;
    }>(`/api/showcase?${qs.toString()}`);
  },
  listProjects: (params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, String(v)]));
    return apiRequest<any>(`/api/projects?${qs.toString()}`);
  },
  createProject: (payload: any) => apiRequest<any>('/api/projects/create', { method: 'POST', body: payload }),
  remixProject: (appId: string, payload: { name?: string; prompt?: string; notes?: string; agent_id?: string; model?: string } = {}) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/remix`, { method: 'POST', body: payload }),
  getPromoRenders: (appId: string) =>
    apiRequest<{ can_manage: boolean; video: any | null; poster: any | null }>(`/api/promo/${encodeURIComponent(appId)}/renders`),
  renderPromoPoster: (appId: string, payload: { mode?: 'poster' | 'video'; timestamp?: number } = {}) =>
    apiRequest<any>(`/api/promo/${encodeURIComponent(appId)}/render-poster`, { method: 'POST', body: payload }),
  renderPromoVideo: (appId: string, payload: { fps?: number } = {}) =>
    apiRequest<any>(`/api/promo/${encodeURIComponent(appId)}/render-video`, { method: 'POST', body: payload }),
  /** 视频渲染是后台任务：POST 立刻返回 job_id，再按 job_id 轮询进度。 */
  getPromoRenderJob: (appId: string, jobId: string) =>
    apiRequest<any>(`/api/promo/${encodeURIComponent(appId)}/render-jobs/${encodeURIComponent(jobId)}`),
  getActivePromoRenderJob: (appId: string) =>
    apiRequest<{ job: any | null }>(`/api/promo/${encodeURIComponent(appId)}/render-jobs/current`),
  deletePromoRender: (appId: string, asset: 'video' | 'poster') =>
    apiRequest<any>(`/api/promo/${encodeURIComponent(appId)}/renders/${asset}`, { method: 'DELETE' }),
  getProject: (appId: string) => apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}`),
  updateProjectMeta: (appId: string, payload: any) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/meta`, { method: 'PATCH', body: payload }),
  buildProject: (appId: string) =>
    apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}/build`, { method: 'POST' }),
  reloadProject: (appId: string) =>
    apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}/reload`, { method: 'POST' }),
  reviseProject: (
    appId: string,
    payload: { prompt: string; notes?: string; agent_id?: string; session_id?: string; model?: string } | string,
    agentId?: string,
  ) => {
    const body = typeof payload === 'string' ? { prompt: payload, agent_id: agentId } : payload;
    return apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}/revise`, { method: 'POST', body });
  },
  deleteProject: (appId: string) =>
    apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}`, { method: 'DELETE' }),
  projectFiles: (appId: string) =>
    apiRequest<{ items: any[] }>(`/api/miniprogram/${encodeURIComponent(appId)}/project-files`),
  readProjectFile: (appId: string, filePath: string) =>
    apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}/project-files?path=${encodeURIComponent(filePath)}`),
  saveProjectFile: (appId: string, filePath: string, content: string) =>
    apiRequest<any>(`/api/miniprogram/${encodeURIComponent(appId)}/project-files`, { method: 'PUT', body: { path: filePath, content } }),
  publishProject: (appId: string, payload: any) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/publish`, { method: 'POST', body: payload }),
  reviewProject: (appId: string, payload: any) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/review`, { method: 'POST', body: payload }),
  unpublishProject: (appId: string) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/unpublish`, { method: 'POST' }),
  rollbackProject: (appId: string, version: number) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/rollback`, { method: 'POST', body: { version } }),
  getProjectAcl: (appId: string) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/acl`),
  updateProjectAcl: (appId: string, payload: any) =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/acl`, { method: 'PUT', body: payload }),
  decideAccessRequest: (appId: string, requestId: string, decision: 'approved' | 'rejected') =>
    apiRequest<any>(`/api/projects/${encodeURIComponent(appId)}/access-requests/${encodeURIComponent(requestId)}/decide`, {
      method: 'POST',
      body: { decision },
    }),

  // Documents
  listDocuments: (params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, String(v)]));
    return apiRequest<any>(`/document/list?${qs.toString()}`);
  },
  createDocument: (payload: any) => apiRequest<any>('/document', { method: 'POST', body: payload }),
  getDocument: (id: string) => apiRequest<any>(`/document/${encodeURIComponent(id)}`),
  updateDocument: (id: string, payload: any) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}`, { method: 'PUT', body: payload }),
  deleteDocument: (id: string) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  readDocumentContent: (id: string) => apiRequest<any>(`/document/${encodeURIComponent(id)}/file`),
  saveDocumentContent: (id: string, content: string) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/file`, { method: 'PUT', body: { content } }),
  sendDocumentToAgent: (id: string, payload: any) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/send`, { method: 'POST', body: payload }),
  getDocumentAcl: (id: string) => apiRequest<any>(`/document/${encodeURIComponent(id)}/acl`),
  updateDocumentAcl: (id: string, payload: any) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/acl`, { method: 'PUT', body: payload }),
  updateDocumentShare: (id: string, payload: { visibility: 'private' | 'public' | 'passcode'; passcode?: string }) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/share`, { method: 'PUT', body: payload }),
  documentWordTemplates: () => apiRequest<{ items: any[] }>('/document/word-templates'),
  documentWordExports: (id: string) =>
    apiRequest<{ items: any[] }>(`/document/${encodeURIComponent(id)}/word-exports`),
  exportDocumentWordArchive: (id: string, payload: any) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/export-word`, {
      method: 'POST',
      body: { ...payload, save_to_files: true },
    }),
  aiConvertDocumentWord: (id: string, payload: any) =>
    apiRequest<any>(`/document/${encodeURIComponent(id)}/ai-convert-word`, {
      method: 'POST',
      body: payload,
    }),
  async downloadDocumentWord(id: string, payload: any): Promise<{ blob: Blob; fileName: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getStoredToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const resp = await fetch(`/document/${encodeURIComponent(id)}/export-word`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ ...payload, save_to_files: false }),
    });
    if (!resp.ok) {
      let msg = `导出失败 (${resp.status})`;
      try {
        const j = await resp.json();
        if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const cd = resp.headers.get('Content-Disposition') || '';
    const utf8Match = cd.match(/filename\*=UTF-8''([^;]+)/i);
    const fileName = utf8Match ? decodeURIComponent(utf8Match[1]) : 'document.docx';
    const blob = await resp.blob();
    return { blob, fileName };
  },

  // Cloud Files & Word Delivery Library
  listManagedFiles: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params)
        .filter(([, v]) => v !== '' && v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    );
    return apiRequest<any>(`/api/files?${qs.toString()}`);
  },
  uploadFileBase64: (payload: { file_name: string; content_type: string; data: string; agent_id?: string }) =>
    apiRequest<any>('/files/upload', { method: 'POST', body: payload }),
  refreshDownloadToken: () =>
    apiRequest<{ download_token: string; expires_in: number }>('/files/refresh-download-token', { method: 'POST' }),
  readLocalFileText: (filePath: string) =>
    apiRequest<{ path: string; fileName?: string; content: string }>(
      `/files/local/text?path=${encodeURIComponent(filePath)}`,
    ),
  deleteManagedFile: (fileId: string) =>
    apiRequest<any>(`/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }),
  batchDeleteManagedFiles: (fileIds: string[]) =>
    apiRequest<{ deleted: string[]; failed: Array<{ file_id: string; error: string }> }>('/files/batch-delete', {
      method: 'POST',
      body: { file_ids: fileIds },
    }),
  updateFileShare: (fileId: string, payload: { visibility: 'private' | 'public' | 'passcode'; passcode?: string }) =>
    apiRequest<any>(`/api/files/${encodeURIComponent(fileId)}/share`, { method: 'PUT', body: payload }),
  async fetchProtectedFileArrayBuffer(fileUrl: string): Promise<ArrayBuffer> {
    const headers: Record<string, string> = {};
    const token = getStoredToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const resp = await fetch(fileUrl, {
      method: 'GET',
      headers,
      credentials: 'include',
    });
    if (!resp.ok) {
      throw new Error(`加载文件失败 (${resp.status})`);
    }
    return resp.arrayBuffer();
  },
  async downloadProtectedFile(fileUrl: string, fallbackName = 'document.docx'): Promise<void> {
    const headers: Record<string, string> = {};
    const token = getStoredToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const resp = await fetch(fileUrl, {
      method: 'GET',
      headers,
      credentials: 'include',
    });
    if (!resp.ok) {
      throw new Error(`下载失败 (${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  },
};
