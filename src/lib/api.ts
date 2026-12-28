import type {
  AccusationRationale,
  AiMode,
  EvidenceId,
  EvidenceItem,
  InterrogationMessage,
  PublicCaseInfo,
  PublicStatement,
  RevealPayload,
  ScoreBreakdown,
  StatementId,
  WitnessId,
} from '../types/game';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, options: RequestInit = {}, sessionToken?: string | null): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
    });
  } catch {
    throw new ApiClientError(0, 'NETWORK_ERROR', 'Network connection lost. Please check your connection and try again.');
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    // non-JSON fallback
  }

  if (!response.ok) {
    const code = typeof payload.error === 'string' ? payload.error : 'REQUEST_FAILED';
    const message =
      typeof payload.message === 'string'
        ? payload.message
        : `Request failed with status ${response.status}.`;
    throw new ApiClientError(response.status, code, message);
  }

  return payload as T;
}

export interface HealthResponse {
  ok: boolean;
  aiConfigured: boolean;
  model: string | null;
}

export interface StartResponse {
  sessionId: string;
  phase: 'investigating';
  aiConfigured: boolean;
  aiMode: AiMode;
  aiNotice: string | null;
  caseInfo: PublicCaseInfo;
  statements: PublicStatement[];
  evidenceCount: number;
}

export interface EvidenceResponse {
  caseNumber: string;
  evidence: EvidenceItem[];
  inspectedEvidenceIds: EvidenceId[];
}

export interface AskResponse {
  witnessId: WitnessId;
  reply: string;
  aiMode: AiMode;
  aiNotice: string | null;
  history: InterrogationMessage[];
}

export interface AccuseResponse {
  phase: 'accused' | 'revealed';
  score: ScoreBreakdown;
  aiNotice: string | null;
}

export const gameApi = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health', { method: 'GET' });
  },

  startCase(): Promise<StartResponse> {
    return requestJson<StartResponse>('/api/start', { method: 'POST', body: JSON.stringify({}) });
  },

  getEvidence(sessionToken: string | null, inspectId?: EvidenceId): Promise<EvidenceResponse> {
    const query = inspectId ? `?inspect=${encodeURIComponent(inspectId)}` : '';
    return requestJson<EvidenceResponse>(`/api/evidence${query}`, { method: 'GET' }, sessionToken);
  },

  askWitness(sessionToken: string, witnessId: WitnessId, question: string): Promise<AskResponse> {
    return requestJson<AskResponse>(
      '/api/ask',
      {
        method: 'POST',
        body: JSON.stringify({ witnessId, question }),
      },
      sessionToken,
    );
  },

  submitAccusation(
    sessionToken: string,
    payload: {
      selectedLieIds: StatementId[];
      rationaleByStatement: Partial<Record<StatementId, AccusationRationale>>;
      generalNote: string;
    },
  ): Promise<AccuseResponse> {
    return requestJson<AccuseResponse>(
      '/api/accuse',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      sessionToken,
    );
  },

  revealCase(sessionToken: string): Promise<RevealPayload> {
    return requestJson<RevealPayload>(
      '/api/reveal',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
      sessionToken,
    );
  },
};
