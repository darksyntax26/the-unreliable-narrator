import { isGeminiConfigured } from '../config.js';
import { getEvidenceLabelMap } from '../game/caseLoader.js';
import { stripAccidentalMetaLeak } from '../game/sanitizers.js';
import type {
  AiMode,
  CaseDefinition,
  InternalStatement,
  InvestigationStage,
  SecretLieEntry,
  StatementId,
} from '../types.js';
import {
  GeminiServiceError,
  logGeminiFallback,
  runJsonInteraction,
  runTextInteraction,
} from './geminiClient.js';
import {
  clampPromptMemory,
  containsNarratorHintLeak,
  type InvestigationMemory,
} from './investigationMemory.js';

interface NarratorGeneratedPayload {
  statements: Array<{
    id: string;
    text: string;
  }>;
}

const NARRATOR_SCHEMA = {
  type: 'object',
  properties: {
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Statement ID such as S1 through S6' },
          text: { type: 'string', description: 'Single crisp literary sentence matching the assigned claim.' },
        },
        required: ['id', 'text'],
      },
    },
  },
  required: ['statements'],
};

function buildDeterministicStatements(caseDef: CaseDefinition): {
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
} {
  const evidenceLabels = getEvidenceLabelMap(caseDef);

  const statements: InternalStatement[] = caseDef.statementTemplates
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((tpl) => ({
      id: tpl.id,
      order: tpl.order,
      slotKey: tpl.slotKey,
      text: tpl.defaultText,
      isLie: tpl.isLie,
      truthFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      relevantWitnessIds: tpl.relevantWitnessIds,
    }));

  const lieLedger: SecretLieEntry[] = caseDef.statementTemplates
    .filter((tpl) => tpl.isLie)
    .sort((a, b) => (a.lieOrder ?? 99) - (b.lieOrder ?? 99))
    .map((tpl, index) => ({
      lieOrder: (tpl.lieOrder ?? (index + 1)) as 1 | 2 | 3,
      statementId: tpl.id,
      falseStatement: tpl.defaultText,
      correctFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      supportingEvidenceLabels: tpl.supportingEvidenceIds.map((id) => evidenceLabels[id] ?? id),
      relevantWitnessIds: tpl.relevantWitnessIds,
      relevantWitnessSummary: tpl.relevantWitnessSummary,
      anchorKeywords: tpl.contradictionKeywords,
    }));

  return { statements, lieLedger };
}

function validateGeneratedSentence(
  candidate: string,
  requiredAnchors: string[],
  forbiddenTerms: string[] = [],
): boolean {
  const trimmed = candidate.trim();
  if (trimmed.length < 35 || trimmed.length > 260) return false;
  if (trimmed.includes('\n')) return false;
  const lower = trimmed.toLowerCase();
  for (const anchor of requiredAnchors) {
    if (!lower.includes(anchor.toLowerCase())) return false;
  }
  for (const forbidden of forbiddenTerms) {
    if (lower.includes(forbidden.toLowerCase())) return false;
  }
  return true;
}

/**
 * AGENT 1 — NARRATOR
 * Responsible strictly for atmospheric briefing delivery, subtle directional hints,
 * and final confession prose. Never exposes the secret lie_ledger directly.
 */
export async function generateNarratorBriefing(caseDef: CaseDefinition): Promise<{
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiMode: AiMode;
  notice?: string;
}> {
  const fallback = buildDeterministicStatements(caseDef);

  if (!isGeminiConfigured()) {
    return {
      ...fallback,
      aiMode: 'fallback',
      notice:
        `Live Gemini API key is not configured on the server. Case ${caseDef.caseNumber} is running with curated archival narration and full investigative gameplay.`,
    };
  }

  try {
    const promptLines = caseDef.statementTemplates.map((tpl) => {
      return `${tpl.id}: Rewrite in refined noir detective prose as EXACTLY ONE sentence. Preserve this exact factual claim without changing any names, times, or objects: "${tpl.defaultText}"`;
    });

    const result = await runJsonInteraction<NarratorGeneratedPayload>({
      systemInstruction:
        'You are the calm, refined archival narrator for a noir detective mystery ("The Unreliable Narrator"). Polish each sentence into evocative, literary single-sentence prose while strictly preserving every name, exact clock time, weapon/cause, key/card ID, and alibi claim given to you. Never hint which claims are false. Never add extra claims or disclaimers. Return strictly valid JSON.',
      input: `Polish these six briefing sentences for Case ${caseDef.caseNumber} (${caseDef.caseTitle}):\n\n${promptLines.join('\n')}`,
      schema: NARRATOR_SCHEMA,
      timeoutMs: 9000,
      retries: 1,
    });

    if (!result?.statements || !Array.isArray(result.statements) || result.statements.length !== 6) {
      throw new GeminiServiceError('invalid_output', 'Narrator did not return exactly 6 statements.', 'Using archival narration.');
    }

    const generatedMap = new Map<StatementId, string>();
    for (const item of result.statements) {
      if (item?.id && typeof item.text === 'string') {
        generatedMap.set(item.id.trim() as StatementId, stripAccidentalMetaLeak(item.text));
      }
    }

    const evidenceLabels = getEvidenceLabelMap(caseDef);
    const statements: InternalStatement[] = [];
    const lieLedger: SecretLieEntry[] = [];

    for (const tpl of caseDef.statementTemplates.slice().sort((a, b) => a.order - b.order)) {
      const candidate = generatedMap.get(tpl.id) ?? '';
      const valid = validateGeneratedSentence(candidate, tpl.requiredAnchors, tpl.forbiddenTerms);
      // Authoritative safeguard: lock back to canonical text if any polished sentence drifts.
      const finalText = valid ? candidate : tpl.defaultText;

      statements.push({
        id: tpl.id,
        order: tpl.order,
        slotKey: tpl.slotKey,
        text: finalText,
        isLie: tpl.isLie,
        truthFact: tpl.truthFact,
        explanation: tpl.explanation,
        supportingEvidenceIds: tpl.supportingEvidenceIds,
        relevantWitnessIds: tpl.relevantWitnessIds,
      });
    }

    const sortedLies = caseDef.statementTemplates
      .filter((t) => t.isLie)
      .sort((a, b) => (a.lieOrder ?? 99) - (b.lieOrder ?? 99));

    for (let i = 0; i < sortedLies.length; i += 1) {
      const tpl = sortedLies[i];
      const stmt = statements.find((s) => s.id === tpl.id)!;
      lieLedger.push({
        lieOrder: (tpl.lieOrder ?? (i + 1)) as 1 | 2 | 3,
        statementId: tpl.id,
        falseStatement: stmt.text,
        correctFact: tpl.truthFact,
        explanation: tpl.explanation,
        supportingEvidenceIds: tpl.supportingEvidenceIds,
        supportingEvidenceLabels: tpl.supportingEvidenceIds.map((id) => evidenceLabels[id] ?? id),
        relevantWitnessIds: tpl.relevantWitnessIds,
        relevantWitnessSummary: tpl.relevantWitnessSummary,
        anchorKeywords: tpl.contradictionKeywords,
      });
    }

    if (
      statements.length !== 6 ||
      lieLedger.length !== 3 ||
      (caseDef.caseNumber === '0427' && !lieLedger[0].falseStatement.includes('9:42'))
    ) {
      logGeminiFallback('narrator', 'create_briefing', 'validation_rejected');
      return { ...fallback, aiMode: 'fallback' };
    }

    return {
      statements,
      lieLedger,
      aiMode: 'gemini',
    };
  } catch (err) {
    logGeminiFallback('narrator', 'create_briefing', err);
    const notice =
      err instanceof GeminiServiceError
        ? err.userMessage
        : 'Live narration fell back to the archival dossier so your investigation can begin immediately.';
    return {
      ...fallback,
      aiMode: 'fallback',
      notice,
    };
  }
}

function buildAdaptiveHintContext(params: {
  caseDef: CaseDefinition;
  target: SecretLieEntry;
  memory?: InvestigationMemory;
}): {
  stage: InvestigationStage;
  inspectedSupportingLabels: string[];
  uninspectedSupportingLabels: string[];
  questionedWitnessNames: string[];
  unquestionedWitnessNames: string[];
  relevantClueTitles: string[];
  relevantDeductionTitles: string[];
  fallbackHint: string;
  memoryBlock: string;
} {
  const { caseDef, target, memory } = params;
  const evidenceLabels = getEvidenceLabelMap(caseDef);
  const inspectedSet = new Set(memory?.inspectedEvidenceIds ?? []);
  const interviewedSet = new Set(memory?.witnessesInterviewedIds ?? []);

  const inspectedSupportingLabels: string[] = [];
  const uninspectedSupportingLabels: string[] = [];
  for (const evId of target.supportingEvidenceIds) {
    const label = evidenceLabels[evId] ?? evId;
    if (inspectedSet.has(evId)) {
      inspectedSupportingLabels.push(label);
    } else {
      uninspectedSupportingLabels.push(label);
    }
  }

  const witnessNameById = new Map(caseDef.witnesses.map((w) => [w.id, w.name]));
  const questionedWitnessNames: string[] = [];
  const unquestionedWitnessNames: string[] = [];
  for (const wId of target.relevantWitnessIds) {
    const name = witnessNameById.get(wId) ?? wId;
    if (interviewedSet.has(wId)) {
      questionedWitnessNames.push(name);
    } else {
      unquestionedWitnessNames.push(name);
    }
  }

  const relevantClueTitles = (memory?.revealedClues ?? [])
    .filter(
      (c) =>
        c.linkedStatementIds.includes(target.statementId) ||
        (c.linkedEvidenceId !== undefined && target.supportingEvidenceIds.includes(c.linkedEvidenceId)),
    )
    .map((c) => c.title)
    .slice(0, 3);

  const relevantDeductionTitles = (memory?.completedDeductions ?? [])
    .filter((d) => d.linkedStatementIds.includes(target.statementId))
    .map((d) => d.title)
    .slice(0, 2);

  const stage: InvestigationStage =
    memory?.stage === 'confrontation' ? 'developing' : (memory?.stage ?? 'opening');

  const baseTemplate =
    caseDef.hintTemplates?.[target.statementId] ??
    `Cross-check ${target.statementId} carefully against ${target.supportingEvidenceLabels.join(' or ')}.`;

  let fallbackHint = baseTemplate;
  if (memory) {
    if (relevantDeductionTitles.length > 0 && inspectedSupportingLabels.length > 0) {
      fallbackHint = `Your deduction "${relevantDeductionTitles[0]}" already touches the same seam as ${target.statementId}; measure it directly against ${inspectedSupportingLabels[0]}.`;
    } else if (relevantClueTitles.length > 0 && unquestionedWitnessNames.length > 0) {
      fallbackHint = `You uncovered "${relevantClueTitles[0]}"—now test that detail in conversation with ${unquestionedWitnessNames[0]} while keeping ${target.statementId} in view.`;
    } else if (relevantClueTitles.length > 0 && inspectedSupportingLabels.length > 0) {
      fallbackHint = `Pair "${relevantClueTitles[0]}" with a closer second look at ${inspectedSupportingLabels[0]}; one detail inside your notes refuses to align with ${target.statementId}.`;
    } else if (inspectedSupportingLabels.length > 0 && questionedWitnessNames.length > 0) {
      fallbackHint = `You have already examined ${inspectedSupportingLabels[0]} and spoken with ${questionedWitnessNames[0]}—compare the exact wording of both against ${target.statementId}.`;
    } else if (inspectedSupportingLabels.length > 0 && uninspectedSupportingLabels.length > 0) {
      fallbackHint = `You opened ${inspectedSupportingLabels[0]}, yet ${uninspectedSupportingLabels[0]} remains unexamined; place both beside ${target.statementId} before deciding.`;
    } else if (inspectedSupportingLabels.length > 0 && unquestionedWitnessNames.length > 0) {
      fallbackHint = `Before ruling on ${target.statementId}, revisit what you logged in ${inspectedSupportingLabels[0]} and put that detail directly to ${unquestionedWitnessNames[0]}.`;
    } else if (inspectedSupportingLabels.length > 0) {
      fallbackHint = `Look a second time at the fine print inside ${inspectedSupportingLabels[0]}—the quiet discrepancy tied to ${target.statementId} is already in your file.`;
    } else if (uninspectedSupportingLabels.length > 0 && memory.totalDetectiveTurns > 0) {
      fallbackHint = `Questions alone will not settle ${target.statementId}; open ${uninspectedSupportingLabels[0]} to weigh the physical record against what you have heard.`;
    } else if (memory.totalDetectiveTurns === 0 && uninspectedSupportingLabels.length > 0) {
      fallbackHint = baseTemplate;
    }
  }

  const lines: string[] = [];
  if (memory) {
    lines.push(`Investigation stage: ${stage} (${memory.progressSummary}).`);
    if (inspectedSupportingLabels.length > 0) {
      lines.push(`Supporting exhibits ALREADY inspected by the detective: ${inspectedSupportingLabels.join(', ')}.`);
    }
    if (uninspectedSupportingLabels.length > 0) {
      lines.push(`Supporting exhibits NOT yet inspected: ${uninspectedSupportingLabels.join(', ')}.`);
    }
    if (questionedWitnessNames.length > 0) {
      lines.push(`Relevant witness(es) already questioned: ${questionedWitnessNames.join(', ')}.`);
    }
    if (unquestionedWitnessNames.length > 0) {
      lines.push(`Relevant witness(es) not yet questioned: ${unquestionedWitnessNames.join(', ')}.`);
    }
    if (relevantClueTitles.length > 0) {
      lines.push(`Relevant clues already uncovered: ${relevantClueTitles.join('; ')}.`);
    }
    if (relevantDeductionTitles.length > 0) {
      lines.push(`Linked deductions completed: ${relevantDeductionTitles.join('; ')}.`);
    }
    if (memory.priorHints.length > 0) {
      lines.push(
        `Previously delivered hints (do NOT repeat their phrasing): ${memory.priorHints
          .map((h) => `[${h.statementId ?? 'note'}] ${h.hint}`)
          .join(' | ')}`,
      );
    }
  }

  return {
    stage,
    inspectedSupportingLabels,
    uninspectedSupportingLabels,
    questionedWitnessNames,
    unquestionedWitnessNames,
    relevantClueTitles,
    relevantDeductionTitles,
    fallbackHint,
    memoryBlock: clampPromptMemory(lines.join('\n')),
  };
}

export async function generateStatementHint(params: {
  caseDef: CaseDefinition;
  lieLedger: SecretLieEntry[];
  alreadyHintedIds: StatementId[];
  preferredStatementId?: StatementId;
  memory?: InvestigationMemory;
}): Promise<{ statementId: StatementId; hint: string; aiMode: AiMode; stage: InvestigationStage }> {
  const { caseDef, lieLedger, alreadyHintedIds, preferredStatementId, memory } = params;
  const unhintedLies = lieLedger.filter((entry) => !alreadyHintedIds.includes(entry.statementId));

  const target =
    (preferredStatementId
      ? unhintedLies.find((entry) => entry.statementId === preferredStatementId)
      : undefined) ?? unhintedLies[0];

  if (!target) {
    throw new Error('ALL_HINTS_USED');
  }

  const ctx = buildAdaptiveHintContext({ caseDef, target, memory });

  if (!isGeminiConfigured()) {
    return {
      statementId: target.statementId,
      hint: ctx.fallbackHint,
      aiMode: 'fallback',
      stage: ctx.stage,
    };
  }

  try {
    const stageDirective =
      ctx.stage === 'closing'
        ? 'The detective is deep into the case; offer a razor-sharp synthesis nudge connecting what they ALREADY examined without spoiling the answer.'
        : ctx.stage === 'developing'
          ? 'The detective is actively gathering clues; acknowledge what they have already touched and nudge them toward the next unchecked detail or witness.'
          : 'The detective is early in the investigation; give an atmospheric, intriguing first pointer toward the physical record.';

    const promptSections = [
      `Case ${caseDef.caseNumber} (${caseDef.caseTitle}).`,
      `Statement to nudge: "${target.falseStatement}".`,
      `Relevant exhibit label(s): ${target.supportingEvidenceLabels.join(', ')}.`,
      ...(ctx.memoryBlock ? ['', ctx.memoryBlock] : []),
      '',
      `${stageDirective} Write a single concise sentence (20–240 characters) without spoiling the true fact, naming the culprit, or calling the statement false.`,
    ];

    const raw = await runTextInteraction({
      systemInstruction:
        'You are the enigmatic, observant archival narrator offering a subtle, single-sentence investigative nudge for a Hint Token. Adapt directly to what the detective has already inspected, uncovered, or asked. Never repeat prior hints, never state the exact true fact, never name the culprit, and never explicitly declare a statement false or reference internal ledgers. Strictly 1 concise sentence.',
      input: promptSections.join('\n'),
      timeoutMs: 8000,
      retries: 1,
    });

    const cleaned = stripAccidentalMetaLeak(raw)
      .replace(/^["“]|["”]$/g, '')
      .trim();

    if (
      cleaned.length < 20 ||
      cleaned.length > 260 ||
      containsNarratorHintLeak(cleaned, target, caseDef)
    ) {
      logGeminiFallback('narrator', 'generate_hint', 'validation_rejected');
      return {
        statementId: target.statementId,
        hint: ctx.fallbackHint,
        aiMode: 'fallback',
        stage: ctx.stage,
      };
    }

    return {
      statementId: target.statementId,
      hint: cleaned,
      aiMode: 'gemini',
      stage: ctx.stage,
    };
  } catch (err) {
    logGeminiFallback('narrator', 'generate_hint', err);
    return {
      statementId: target.statementId,
      hint: ctx.fallbackHint,
      aiMode: 'fallback',
      stage: ctx.stage,
    };
  }
}

export async function generateNarratorConfession(
  caseDef: CaseDefinition,
  lieLedger: SecretLieEntry[],
  liesIdentified: number,
  totalScore: number,
  memory?: InvestigationMemory,
): Promise<{ confession: string; aiMode: AiMode }> {
  const buildFallbackConfession = (): string => {
    if (!memory) return caseDef.defaultConfession;
    const epilogueParts: string[] = [];
    if (memory.witnessesInterviewedNames.length > 0) {
      epilogueParts.push(`questioned ${memory.witnessesInterviewedNames.join(', ')}`);
    }
    if (memory.inspectedEvidenceIds.length > 0) {
      epilogueParts.push(`examined ${memory.inspectedEvidenceIds.length} of ${caseDef.evidence.length} exhibits`);
    }
    if (memory.revealedClues.length > 0) {
      epilogueParts.push(`uncovered ${memory.revealedClues.length} hidden clue(s)`);
    }
    if (epilogueParts.length === 0) return caseDef.defaultConfession;
    const hintClause =
      memory.hintsUsed === 0
        ? 'without spending a single hint'
        : `leaning on ${memory.hintsUsed} hint(s)`;
    return `${caseDef.defaultConfession} Along the way, you ${epilogueParts.join(', ')}, and reached your verdict ${hintClause}.`;
  };

  if (!isGeminiConfigured()) {
    return { confession: buildFallbackConfession(), aiMode: 'fallback' };
  }

  try {
    const culpritName = caseDef.culprit?.name ?? caseDef.witnesses.find((w) => w.isCulprit)?.name ?? 'the culprit';
    const lieSummary = lieLedger
      .map((l) => `${l.lieOrder}. Claimed: "${l.falseStatement}" | Truth: ${l.correctFact}`)
      .join('\n');

    const investigationLine = memory
      ? `\nDetective's investigation path: ${memory.progressSummary}; ${memory.hintsUsed} hint(s) used; ${memory.pressuredWitnessIds.length} witness(es) pressed.`
      : '';

    const text = await runTextInteraction({
      systemInstruction:
        `You are the refined, quietly unrepentant archival narrator from Case ${caseDef.caseNumber} (${caseDef.caseTitle}), now exposed at the end of a detective mystery. Write a single atmospheric literary paragraph of 4 to 6 sentences delivering your confession. Address the detective directly in second person ("you"). Reference all three deliberate lies, acknowledge ${culpritName} as the responsible party, subtly reflect the detective's actual path through the case, and stay consistent with the resolution. Never break character or use bullet points.`,
      input: `The detective identified ${liesIdentified} of 3 lies and scored ${totalScore}/60.${investigationLine}\n\nThe three deliberate lies you planted:\n${lieSummary}\n\nCase resolution: ${caseDef.caseResolutionSummary}\n\nDeliver the final confession.`,
      timeoutMs: 9000,
      retries: 1,
    });

    const cleaned = stripAccidentalMetaLeak(text);
    if (cleaned.length < 120) {
      logGeminiFallback('narrator', 'generate_confession', 'validation_rejected');
      return { confession: buildFallbackConfession(), aiMode: 'fallback' };
    }
    return { confession: cleaned, aiMode: 'gemini' };
  } catch (err) {
    logGeminiFallback('narrator', 'generate_confession', err);
    return { confession: buildFallbackConfession(), aiMode: 'fallback' };
  }
}
