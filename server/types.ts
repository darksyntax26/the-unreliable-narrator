export type WitnessId = 'priya' | 'mohan' | 'rao';

export type EvidenceId =
  | 'ev_clock'
  | 'ev_opener'
  | 'ev_call_record'
  | 'ev_kitchen_log'
  | 'ev_statements';

export type StatementId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6';

export type AiMode = 'gemini' | 'fallback';

export type GamePhase = 'investigating' | 'accused' | 'revealed';

export interface PublicStatement {
  id: StatementId;
  order: number;
  text: string;
}

export interface SecretLieEntry {
  lieOrder: 1 | 2 | 3;
  statementId: StatementId;
  falseStatement: string;
  correctFact: string;
  explanation: string;
  supportingEvidenceIds: EvidenceId[];
  supportingEvidenceLabels: string[];
  relevantWitnessIds: WitnessId[];
  relevantWitnessSummary: string;
  anchorKeywords: string[];
}

export interface InternalStatement {
  id: StatementId;
  order: number;
  slotKey: 'true_time' | 'lie_clock' | 'lie_weapon' | 'true_kitchen' | 'lie_alibi' | 'true_inspector';
  text: string;
  isLie: boolean;
  truthFact: string;
  explanation: string;
  supportingEvidenceIds: EvidenceId[];
  relevantWitnessIds: WitnessId[];
}

export interface EvidenceDetailRow {
  label: string;
  value: string;
}

export interface EvidenceItem {
  id: EvidenceId;
  catalogCode: string;
  name: string;
  category: string;
  locationFound: string;
  collectedAt: string;
  visualType: 'photo_clock' | 'photo_opener' | 'doc_call_log' | 'doc_kitchen_log' | 'doc_statements';
  summary: string;
  description: string;
  forensicObservation: string;
  details: EvidenceDetailRow[];
  relatedWitnessIds: WitnessId[];
  keyInsight: string;
}

export interface WitnessProfilePublic {
  id: WitnessId;
  name: string;
  role: string;
  locationDuringCrime: string;
  shortBio: string;
  demeanor: string;
  suggestedQuestions: string[];
}

export interface WitnessDefinition extends WitnessProfilePublic {
  isCulprit: boolean;
  systemPersona: string;
  knownFacts: string[];
  boundaries: string[];
  fallbackReplies: Array<{
    keywords: string[];
    reply: string;
  }>;
  defaultFallback: string;
}

export interface PublicCaseInfo {
  caseNumber: string;
  caseTitle: string;
  subtitle: string;
  location: string;
  date: string;
  victim: {
    name: string;
    age: number;
    occupation: string;
    timeOfDeathLabel: string;
    causeSummary: string;
  };
  briefDescription: string;
  objectives: string[];
  introNote: string;
  witnesses: WitnessProfilePublic[];
}

export interface CaseDefinition {
  caseNumber: string;
  caseTitle: string;
  subtitle: string;
  location: string;
  date: string;
  victim: PublicCaseInfo['victim'];
  briefDescription: string;
  objectives: string[];
  introNote: string;
  establishedTruth: string[];
  statementTemplates: Array<{
    id: StatementId;
    order: number;
    slotKey: InternalStatement['slotKey'];
    lieOrder?: 1 | 2 | 3;
    isLie: boolean;
    defaultText: string;
    requiredAnchors: string[];
    forbiddenTerms?: string[];
    truthFact: string;
    explanation: string;
    supportingEvidenceIds: EvidenceId[];
    relevantWitnessIds: WitnessId[];
    relevantWitnessSummary: string;
    contradictionKeywords: string[];
  }>;
  evidence: EvidenceItem[];
  witnesses: WitnessDefinition[];
  defaultConfession: string;
  caseResolutionSummary: string;
}

export interface InterrogationMessage {
  id: string;
  witnessId: WitnessId;
  sender: 'detective' | 'witness';
  text: string;
  timestamp: string;
  mode?: AiMode;
}

export interface PlayerAccusationInput {
  selectedLieIds: StatementId[];
  rationaleByStatement?: Partial<Record<StatementId, {
    evidenceId?: EvidenceId | '';
    explanation?: string;
  }>>;
  generalNote?: string;
}

export interface StatementEvaluation {
  statementId: StatementId;
  statementText: string;
  playerVerdict: 'lie' | 'true';
  pointsAwarded: number;
  maxPoints: number;
  verdictCorrect: boolean;
  evidenceBonusAwarded: boolean;
  evidenceBonusPoints: number;
  judgeFeedback: string;
  submittedEvidenceId?: EvidenceId | null;
  submittedExplanation?: string;
}

export interface ScoreBreakdown {
  totalScore: number;
  maxPossibleScore: number;
  liesIdentified: number;
  totalLies: number;
  truthsIdentified: number;
  totalTruths: number;
  evidenceBonusesEarned: number;
  pointsFromLies: number;
  pointsFromTruths: number;
  pointsFromEvidence: number;
  rankTitle: string;
  summaryFeedback: string;
  duplicatePrevented?: boolean;
  evaluatedAt: string;
  aiMode: AiMode;
  statementEvaluations: Array<{
    statementId: StatementId;
    statementText: string;
    playerVerdict: 'lie' | 'true';
    verdictCorrect: boolean;
    pointsAwarded: number;
    evidenceBonusAwarded: boolean;
    evidenceBonusPoints: number;
    judgeFeedback: string;
    submittedEvidenceId?: EvidenceId | null;
    submittedEvidenceLabel?: string | null;
    submittedExplanation?: string;
  }>;
}

export interface RevealPayload {
  caseNumber: string;
  caseTitle: string;
  score: ScoreBreakdown;
  culprit: {
    name: string;
    role: string;
    motive: string;
  };
  establishedTruth: string[];
  lieLedger: Array<{
    lieOrder: 1 | 2 | 3;
    statementId: StatementId;
    falseStatement: string;
    correctFact: string;
    explanation: string;
    supportingEvidenceIds: EvidenceId[];
    supportingEvidenceLabels: string[];
    relevantWitnessIds: WitnessId[];
    relevantWitnessSummary: string;
    playerCaughtLie: boolean;
    evidenceBonusEarned: boolean;
  }>;
  trueStatements: Array<{
    statementId: StatementId;
    text: string;
    verificationNote: string;
    playerMarkedTrue: boolean;
  }>;
  confession: string;
  caseResolutionSummary: string;
  aiMode: AiMode;
}

export interface GameSession {
  sessionId: string;
  caseNumber: string;
  createdAt: string;
  phase: GamePhase;
  aiModeUsed: AiMode;
  aiNotice?: string;
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  interrogationHistory: Record<WitnessId, InterrogationMessage[]>;
  inspectedEvidenceIds: EvidenceId[];
  submittedAccusation?: PlayerAccusationInput;
  score?: ScoreBreakdown;
  revealedPayload?: RevealPayload;
  lastAskAt?: number;
}
