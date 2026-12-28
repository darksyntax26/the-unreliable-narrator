import fs from 'node:fs';
import path from 'node:path';
import type { CaseDefinition, EvidenceId, EvidenceItem, PublicCaseInfo, WitnessDefinition, WitnessId } from '../types.js';

let cachedCase: CaseDefinition | null = null;

function resolveCasePath(caseFile = 'case_0427.json'): string {
  const candidates = [
    path.resolve(process.cwd(), 'server', 'data', caseFile),
    path.resolve(process.cwd(), 'data', caseFile),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Case file not found: ${caseFile}`);
}

export function loadCase0427(): CaseDefinition {
  if (cachedCase) return cachedCase;

  const filePath = resolveCasePath('case_0427.json');
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as CaseDefinition;

  if (parsed.statementTemplates.length !== 6) {
    throw new Error('Invalid case definition: must contain exactly 6 statements.');
  }

  const lies = parsed.statementTemplates.filter((s) => s.isLie);
  const truths = parsed.statementTemplates.filter((s) => !s.isLie);
  if (lies.length !== 3 || truths.length !== 3) {
    throw new Error('Invalid case definition: must contain exactly 3 lies and 3 truths.');
  }

  const firstLie = lies.find((l) => l.lieOrder === 1);
  if (!firstLie || !firstLie.defaultText.includes('9:42')) {
    throw new Error('Invalid case definition: first deliberate lie must be the 9:42 PM clock claim.');
  }

  cachedCase = parsed;
  return cachedCase;
}

export function getPublicCaseInfo(caseDef: CaseDefinition): PublicCaseInfo {
  return {
    caseNumber: caseDef.caseNumber,
    caseTitle: caseDef.caseTitle,
    subtitle: caseDef.subtitle,
    location: caseDef.location,
    date: caseDef.date,
    victim: caseDef.victim,
    briefDescription: caseDef.briefDescription,
    objectives: caseDef.objectives,
    introNote: caseDef.introNote,
    witnesses: caseDef.witnesses.map((w) => ({
      id: w.id,
      name: w.name,
      role: w.role,
      locationDuringCrime: w.locationDuringCrime,
      shortBio: w.shortBio,
      demeanor: w.demeanor,
      suggestedQuestions: w.suggestedQuestions,
    })),
  };
}

export function getWitnessDefinition(caseDef: CaseDefinition, witnessId: WitnessId): WitnessDefinition | undefined {
  return caseDef.witnesses.find((w) => w.id === witnessId);
}

export function getEvidenceItem(caseDef: CaseDefinition, evidenceId: EvidenceId): EvidenceItem | undefined {
  return caseDef.evidence.find((e) => e.id === evidenceId);
}

export function getEvidenceLabelMap(caseDef: CaseDefinition): Record<EvidenceId, string> {
  const map = {} as Record<EvidenceId, string>;
  for (const item of caseDef.evidence) {
    map[item.id] = `${item.catalogCode} — ${item.name}`;
  }
  return map;
}
