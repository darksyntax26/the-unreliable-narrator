import type {
  AccusationRationale,
  AiMode,
  AuthProvidersResponse,
  CampaignCaseSummary,
  CaseId,
  ClueDiscoveryState,
  CoopRoomSnapshot,
  DetectiveToolId,
  EvidenceId,
  EvidenceIntelligenceSnapshot,
  EvidenceItem,
  InterrogationMessage,
  InvestigationStage,
  InvestigationStateSnapshot,
  PublicCaseInfo,
  PublicCombinationState,
  PublicPlayerProfile,
  PublicStatement,
  RevealPayload,
  RevealedHint,
  RewardInventory,
  ScannerLink,
  ScoreBreakdown,
  StatementId,
  WitnessId,
} from '../types/game';

const MAX_RETRY_AFTER_SECONDS = 86_400;

export function parseRetryAfterSeconds(
  headerValue: string | null,
  payloadValue?: unknown,
): number | undefined {
  if (typeof payloadValue === 'number' && Number.isFinite(payloadValue) && payloadValue > 0) {
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(payloadValue));
  }
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(seconds));
    }
    return undefined;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaSeconds = Math.ceil((parsedDateMs - Date.now()) / 1000);
    if (deltaSeconds > 0) {
      return Math.min(MAX_RETRY_AFTER_SECONDS, deltaSeconds);
    }
  }
  return undefined;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    if (retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

export async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  sessionToken?: string | null,
): Promise<T> {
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
      credentials: 'same-origin',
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
    const retryAfterSeconds = parseRetryAfterSeconds(
      response.headers?.get('Retry-After') ?? null,
      payload.retryAfterSeconds,
    );
    throw new ApiClientError(response.status, code, message, retryAfterSeconds);
  }

  return payload as T;
}

export interface HealthResponse {
  ok: boolean;
  version?: string;
  dbProvider?: string;
  sessionProvider?: string;
  aiConfigured: boolean;
  model: string | null;
}

export interface ResumeSessionResponse {
  resumed: boolean;
  hasSessionToken: boolean;
  caseId: CaseId;
  caseNumber: string;
  phase: 'investigating' | 'accused' | 'revealed';
  aiConfigured: boolean;
  aiMode: AiMode;
  aiNotice: string | null;
  caseInfo: PublicCaseInfo;
  statements: PublicStatement[];
  evidence: EvidenceItem[];
  inspectedEvidenceIds: EvidenceId[];
  interrogationHistory: Record<WitnessId, InterrogationMessage[]>;
  hintsUsed: number;
  revealedHints: RevealedHint[];
  scannerUsed: boolean;
  scannerLinks: ScannerLink[];
  retryUsedCount: number;
  pressuredWitnessIds: WitnessId[];
  submittedLieIds: StatementId[];
  submittedRationales: Partial<Record<StatementId, AccusationRationale>>;
  generalNote: string;
  score: ScoreBreakdown | null;
  reveal: RevealPayload | null;
  investigationState?: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
}

export interface ProfileResponse {
  profile: PublicPlayerProfile;
}

export interface CasesResponse {
  cases: CampaignCaseSummary[];
  profile: PublicPlayerProfile;
}

export interface StartResponse {
  sessionId: string;
  caseId: CaseId;
  phase: 'investigating';
  aiConfigured: boolean;
  aiMode: AiMode;
  aiNotice: string | null;
  caseInfo: PublicCaseInfo;
  statements: PublicStatement[];
  evidenceCount: number;
  hintsUsed: number;
  scannerUsed: boolean;
  retryUsedCount: number;
  investigationState?: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
}

export interface ClueDiscoverResponse {
  message: string;
  newState: ClueDiscoveryState;
  xpAwarded: number;
  revealDetail: string | null;
  unlockedLocationIds: string[];
  newlyUnlockedAchievements: Array<{ id: string; title: string; description: string }>;
  investigationState: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
  inspectedEvidenceIds: EvidenceId[];
}

export interface HotspotInspectResponse {
  message: string;
  hotspotId: string;
  hiddenDetail: string | null;
  linkedEvidenceId: EvidenceId | null;
  xpAwarded: number;
  unlockedLocationIds: string[];
  grantedClueId: string | null;
  newClueState: ClueDiscoveryState | null;
  newlyUnlockedAchievements: Array<{ id: string; title: string; description: string }>;
  investigationState: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
  inspectedEvidenceIds: EvidenceId[];
}

export interface ClueCombineResponse {
  alreadyCombined: boolean;
  message: string;
  xpAwarded: number;
  combination: PublicCombinationState;
  investigationState: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
}

export interface PuzzleSolveResponse {
  ok: boolean;
  solved: boolean;
  alreadySolved: boolean;
  message: string;
  rewardMessage: string | null;
  xpAwarded: number;
  rewardClueId: string | null;
  unlockedLocationId: string | null;
  newlyUnlockedAchievements: Array<{ id: string; title: string; description: string }>;
  investigationState: InvestigationStateSnapshot;
  profile: PublicPlayerProfile;
}

export interface EvidenceResponse {
  caseId: CaseId;
  caseNumber: string;
  evidence: EvidenceItem[];
  inspectedEvidenceIds: EvidenceId[];
}

export interface AskResponse {
  witnessId: WitnessId;
  reply: string;
  aiMode: AiMode;
  aiNotice: string | null;
  confrontedEvidenceLabel?: string | null;
  stage?: InvestigationStage | null;
  history: InterrogationMessage[];
}

export interface RetryQuestionResponse extends AskResponse {
  retryUsedCount: number;
  inventory: RewardInventory;
}

export interface HintResponse {
  hint: RevealedHint;
  hintsUsed: number;
  revealedHints: RevealedHint[];
  inventory: RewardInventory;
}

export interface ScanResponse {
  alreadyScanned: boolean;
  links: ScannerLink[];
  createdAt: string;
  inventory: RewardInventory;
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

  getProfile(): Promise<ProfileResponse> {
    return requestJson<ProfileResponse>('/api/profile', { method: 'GET' });
  },

  getCases(): Promise<CasesResponse> {
    return requestJson<CasesResponse>('/api/cases', { method: 'GET' });
  },

  startCase(caseId: CaseId = 'case_0427'): Promise<StartResponse> {
    return requestJson<StartResponse>('/api/start', {
      method: 'POST',
      body: JSON.stringify({ caseId }),
    });
  },

  resumeSession(sessionToken?: string | null): Promise<ResumeSessionResponse> {
    return requestJson<ResumeSessionResponse>(
      '/api/session/resume',
      { method: 'GET' },
      sessionToken,
    );
  },

  getEvidence(sessionToken: string | null, inspectId?: EvidenceId): Promise<EvidenceResponse> {
    const query = inspectId ? `?inspect=${encodeURIComponent(inspectId)}` : '';
    return requestJson<EvidenceResponse>(`/api/evidence${query}`, { method: 'GET' }, sessionToken);
  },

  askWitness(
    sessionToken: string,
    witnessId: WitnessId,
    question: string,
    evidenceId?: EvidenceId,
  ): Promise<AskResponse> {
    return requestJson<AskResponse>(
      '/api/ask',
      {
        method: 'POST',
        body: JSON.stringify(evidenceId ? { witnessId, question, evidenceId } : { witnessId, question }),
      },
      sessionToken,
    );
  },

  retryWitnessQuestion(
    sessionToken: string,
    witnessId: WitnessId,
    question: string,
    evidenceId?: EvidenceId,
  ): Promise<RetryQuestionResponse> {
    return requestJson<RetryQuestionResponse>(
      '/api/retry-question',
      {
        method: 'POST',
        body: JSON.stringify(evidenceId ? { witnessId, question, evidenceId } : { witnessId, question }),
      },
      sessionToken,
    );
  },

  requestHint(sessionToken: string, statementId?: StatementId): Promise<HintResponse> {
    return requestJson<HintResponse>(
      '/api/hint',
      {
        method: 'POST',
        body: JSON.stringify(statementId ? { statementId } : {}),
      },
      sessionToken,
    );
  },

  runScanner(sessionToken: string): Promise<ScanResponse> {
    return requestJson<ScanResponse>(
      '/api/scan',
      {
        method: 'POST',
        body: JSON.stringify({}),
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

  getInvestigationState(sessionToken: string): Promise<{ investigationState: InvestigationStateSnapshot }> {
    return requestJson<{ investigationState: InvestigationStateSnapshot }>(
      '/api/investigation/state',
      { method: 'GET' },
      sessionToken,
    );
  },

  getIntelligence(sessionToken: string): Promise<{ intelligence: EvidenceIntelligenceSnapshot }> {
    return requestJson<{ intelligence: EvidenceIntelligenceSnapshot }>(
      '/api/investigation/intelligence',
      { method: 'GET' },
      sessionToken,
    );
  },

  getAuthProviders(): Promise<AuthProvidersResponse> {
    return requestJson<AuthProvidersResponse>('/api/auth/providers', { method: 'GET' });
  },

  visitLocation(
    sessionToken: string,
    locationId: string,
  ): Promise<{ investigationState: InvestigationStateSnapshot; profile: PublicPlayerProfile }> {
    return requestJson<{ investigationState: InvestigationStateSnapshot; profile: PublicPlayerProfile }>(
      '/api/location/visit',
      { method: 'POST', body: JSON.stringify({ locationId }) },
      sessionToken,
    );
  },

  discoverClue(
    sessionToken: string,
    payload: { clueId: string; toolId?: DetectiveToolId; state?: ClueDiscoveryState },
  ): Promise<ClueDiscoverResponse> {
    return requestJson<ClueDiscoverResponse>(
      '/api/clue/discover',
      { method: 'POST', body: JSON.stringify(payload) },
      sessionToken,
    );
  },

  inspectHotspot(
    sessionToken: string,
    payload: { hotspotId: string; toolId?: DetectiveToolId },
  ): Promise<HotspotInspectResponse> {
    return requestJson<HotspotInspectResponse>(
      '/api/hotspot/inspect',
      { method: 'POST', body: JSON.stringify(payload) },
      sessionToken,
    );
  },

  combineClues(
    sessionToken: string,
    clueA: string,
    clueB: string,
  ): Promise<ClueCombineResponse> {
    return requestJson<ClueCombineResponse>(
      '/api/clue/combine',
      { method: 'POST', body: JSON.stringify({ clueA, clueB }) },
      sessionToken,
    );
  },

  solvePuzzle(
    sessionToken: string,
    payload: { puzzleId: string; selection?: string[]; orderedIds?: string[]; choice?: string },
  ): Promise<PuzzleSolveResponse> {
    return requestJson<PuzzleSolveResponse>(
      '/api/puzzle/solve',
      { method: 'POST', body: JSON.stringify(payload) },
      sessionToken,
    );
  },
};

export const roomApi = {
  createRoom(
    sessionToken: string,
    displayName?: string,
  ): Promise<{ room: CoopRoomSnapshot }> {
    return requestJson<{ room: CoopRoomSnapshot }>(
      '/api/rooms',
      {
        method: 'POST',
        body: JSON.stringify(displayName ? { displayName } : {}),
      },
      sessionToken,
    );
  },

  joinRoom(
    roomCode: string,
    displayName?: string,
  ): Promise<{ room: CoopRoomSnapshot }> {
    return requestJson<{ room: CoopRoomSnapshot }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/join`,
      {
        method: 'POST',
        body: JSON.stringify(displayName ? { displayName } : {}),
      },
    );
  },

  getRoom(roomCode: string): Promise<{ room: CoopRoomSnapshot }> {
    return requestJson<{ room: CoopRoomSnapshot }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}`,
      { method: 'GET' },
    );
  },

  syncRoom(
    roomCode: string,
    payload: {
      expectedVersion: number;
      sharedFlags?: StatementId[];
      sharedNotes?: string;
      sharedRationales?: Partial<Record<StatementId, EvidenceId | ''>>;
      discovery?: { kind: 'exhibit' | 'clue' | 'note'; id: string; label: string };
    },
  ): Promise<{ room: CoopRoomSnapshot }> {
    return requestJson<{ room: CoopRoomSnapshot }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/sync`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  askInRoom(
    roomCode: string,
    payload: { witnessId: WitnessId; question: string; evidenceId?: EvidenceId },
  ): Promise<{ room: CoopRoomSnapshot; reply: string }> {
    return requestJson<{ room: CoopRoomSnapshot; reply: string }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/ask`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  leaveRoom(roomCode: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/leave`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  closeRoom(roomCode: string): Promise<{ room: CoopRoomSnapshot }> {
    return requestJson<{ room: CoopRoomSnapshot }>(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/close`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  pollRoomEvents(
    roomCode: string,
    afterEventId = 0,
  ): Promise<{
    events: Array<{ eventId: number; eventType: string; createdAt: string }>;
    latestEventId: number;
    room: CoopRoomSnapshot;
  }> {
    return requestJson(
      `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/events/poll?after=${encodeURIComponent(String(afterEventId))}`,
      { method: 'GET' },
    );
  },
};
