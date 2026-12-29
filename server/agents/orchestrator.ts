import { evaluateAccusation } from '../services/judgeService.js';
import { buildInvestigationMemory } from '../services/investigationMemory.js';
import {
  generateNarratorBriefing,
  generateNarratorConfession,
  generateStatementHint,
} from '../services/narratorService.js';
import { interrogateWitness } from '../services/witnessService.js';
import type {
  AgentExecutionTelemetry,
  CaseDefinition,
  GameSession,
  InterrogationMessage,
  InvestigationStateSnapshot,
  PlayerAccusationInput,
  StatementId,
  WitnessId,
} from '../types.js';

function recordTelemetry(
  session: GameSession | undefined,
  entry: AgentExecutionTelemetry,
): void {
  if (!session) return;
  session.telemetry.push(entry);
  if (session.telemetry.length > 60) {
    session.telemetry = session.telemetry.slice(-60);
  }
}

/**
 * Multi-Agent Orchestrator
 * Coordinates Agent 1 (Narrator), Agent 2 (Witness), and Agent 3 (Judge).
 * Agent 4 (Case Designer) intentionally remains strictly offline CLI tooling.
 */
export const agentOrchestrator = {
  async createBriefing(caseDef: CaseDefinition) {
    const start = Date.now();
    const res = await generateNarratorBriefing(caseDef);
    const telemetry: AgentExecutionTelemetry = {
      agent: 'narrator',
      action: 'create_briefing',
      mode: res.aiMode,
      durationMs: Date.now() - start,
      fallbackUsed: res.aiMode === 'fallback',
    };
    return { ...res, telemetry };
  },

  async createHint(params: {
    session: GameSession;
    caseDef: CaseDefinition;
    preferredStatementId?: StatementId;
    snapshot?: InvestigationStateSnapshot | null;
  }) {
    const start = Date.now();
    const alreadyHintedIds = params.session.revealedHints
      .map((h) => h.statementId)
      .filter((id): id is StatementId => Boolean(id));

    const memory = buildInvestigationMemory({
      session: params.session,
      caseDef: params.caseDef,
      snapshot: params.snapshot,
    });

    const res = await generateStatementHint({
      caseDef: params.caseDef,
      lieLedger: params.session.lieLedger,
      alreadyHintedIds,
      preferredStatementId: params.preferredStatementId,
      memory,
    });

    recordTelemetry(params.session, {
      agent: 'narrator',
      action: 'generate_hint',
      mode: res.aiMode,
      durationMs: Date.now() - start,
      fallbackUsed: res.aiMode === 'fallback',
    });

    return res;
  },

  async askWitness(params: {
    session: GameSession;
    caseDef: CaseDefinition;
    witnessId: WitnessId;
    question: string;
    history: InterrogationMessage[];
    pressureMode?: boolean;
    confrontedEvidenceId?: string;
    discoveredClues?: string[];
    snapshot?: InvestigationStateSnapshot | null;
  }) {
    const start = Date.now();
    const memory = buildInvestigationMemory({
      session: params.session,
      caseDef: params.caseDef,
      snapshot: params.snapshot,
      focusWitnessId: params.witnessId,
      question: params.question,
      confrontedEvidenceId: params.confrontedEvidenceId,
      pressureMode: params.pressureMode,
    });

    const res = await interrogateWitness({
      caseDef: params.caseDef,
      witnessId: params.witnessId,
      question: params.question,
      history: params.history,
      pressureMode: params.pressureMode,
      confrontedEvidenceId: params.confrontedEvidenceId,
      discoveredClues: params.discoveredClues,
      memory,
    });

    recordTelemetry(params.session, {
      agent: 'witness',
      action: params.confrontedEvidenceId
        ? 'evidence_confrontation'
        : params.pressureMode
          ? 'pressure_interrogation'
          : 'interrogation',
      mode: res.aiMode,
      durationMs: Date.now() - start,
      fallbackUsed: res.aiMode === 'fallback',
    });

    return res;
  },

  async judgeAccusation(params: {
    session: GameSession;
    caseDef: CaseDefinition;
    input: PlayerAccusationInput;
  }) {
    const start = Date.now();
    const res = await evaluateAccusation(params);

    recordTelemetry(params.session, {
      agent: 'judge',
      action: 'evaluate_accusation',
      mode: res.score.aiMode,
      durationMs: Date.now() - start,
      fallbackUsed: res.score.aiMode === 'fallback',
    });

    return res;
  },

  async unsealConfession(params: {
    session: GameSession;
    caseDef: CaseDefinition;
    snapshot?: InvestigationStateSnapshot | null;
  }) {
    const start = Date.now();
    const memory = buildInvestigationMemory({
      session: params.session,
      caseDef: params.caseDef,
      snapshot: params.snapshot,
    });

    const res = await generateNarratorConfession(
      params.caseDef,
      params.session.lieLedger,
      params.session.score?.liesIdentified ?? 0,
      params.session.score?.totalScore ?? 0,
      memory,
    );

    recordTelemetry(params.session, {
      agent: 'narrator',
      action: 'generate_confession',
      mode: res.aiMode,
      durationMs: Date.now() - start,
      fallbackUsed: res.aiMode === 'fallback',
    });

    return res;
  },
};
