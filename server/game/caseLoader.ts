import fs from 'node:fs';
import path from 'node:path';
import type {
  CampaignCaseSummary,
  CaseDefinition,
  CaseId,
  DifficultyLevel,
  EvidenceId,
  EvidenceItem,
  PlayerProfile,
  PublicCaseInfo,
  WitnessDefinition,
  WitnessId,
} from '../types.js';
import { assertValidCaseDefinition } from './caseValidator.js';
import { buildPublicCrimeScene, buildPublicLocations, buildPublicPuzzles } from './investigationEngine.js';

const CAMPAIGN_FILES: readonly string[] = [
  'case_0427.json',
  'case_0428.json',
  'case_0429.json',
  'case_0430.json',
  'case_0431.json',
  'case_0432.json',
  'case_0433.json',
];

export const DEFAULT_CASE_ID: CaseId = 'case_0427';

let cachedCases: Map<string, CaseDefinition> | null = null;

function resolveCasePath(caseFile: string): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'server', 'data', caseFile),
    path.resolve(process.cwd(), 'data', caseFile),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normalizeCaseMetadata(parsed: CaseDefinition): CaseDefinition {
  const caseId = parsed.caseId || `case_${parsed.caseNumber}`;
  const culpritWitness = parsed.witnesses.find((w) => w.isCulprit);
  return {
    ...parsed,
    caseId,
    levelNumber: parsed.levelNumber ?? 1,
    difficulty: (parsed.difficulty ?? 'Easy') as DifficultyLevel,
    unlockRequiresCaseId: parsed.unlockRequiresCaseId ?? null,
    coverAssetKey: parsed.coverAssetKey ?? caseId,
    timelineEvents: parsed.timelineEvents ?? [],
    culprit: parsed.culprit ?? (culpritWitness
      ? {
          witnessId: culpritWitness.id,
          name: culpritWitness.name,
          role: culpritWitness.role,
          motive: 'Exposed through verified forensic records and witness testimony.',
        }
      : undefined),
  };
}

export function loadCampaignCases(): CaseDefinition[] {
  if (!cachedCases) {
    const map = new Map<string, CaseDefinition>();
    for (const fileName of CAMPAIGN_FILES) {
      const filePath = resolveCasePath(fileName);
      if (!filePath) {
        // Optional Levels 05–07 are loaded as soon as they exist; core 0427–0430 are mandatory.
        if (['case_0427.json', 'case_0428.json', 'case_0429.json', 'case_0430.json'].includes(fileName)) {
          throw new Error(`Mandatory campaign case file not found: ${fileName}`);
        }
        continue;
      }
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = normalizeCaseMetadata(JSON.parse(raw) as CaseDefinition);
      assertValidCaseDefinition(parsed);
      const key = parsed.caseId!;
      if (map.has(key)) {
        throw new Error(`Duplicate caseId in campaign registry: ${key}`);
      }
      map.set(key, parsed);
    }
    cachedCases = map;
  }

  return Array.from(cachedCases.values()).sort(
    (a, b) => (a.levelNumber ?? 99) - (b.levelNumber ?? 99),
  );
}

export function getCaseById(caseId: string): CaseDefinition | undefined {
  loadCampaignCases();
  return cachedCases?.get(caseId);
}

export function resetCaseCacheForTest(): void {
  cachedCases = null;
}

export function getDefaultCase(): CaseDefinition {
  return loadCase0427();
}

export function loadCase0427(): CaseDefinition {
  const found = getCaseById(DEFAULT_CASE_ID);
  if (!found) {
    throw new Error('Default campaign case_0427 is missing.');
  }
  return found;
}

export function listCampaignSummaries(profile?: PlayerProfile): CampaignCaseSummary[] {
  const cases = loadCampaignCases();
  const unlockedSet = new Set<string>(profile?.unlockedCaseIds ?? [DEFAULT_CASE_ID]);
  unlockedSet.add(DEFAULT_CASE_ID);

  return cases.map((caseDef) => {
    const caseId = caseDef.caseId!;
    const progress = profile?.caseProgress?.[caseId];
    return {
      caseId,
      levelNumber: caseDef.levelNumber ?? 1,
      difficulty: caseDef.difficulty ?? 'Easy',
      caseNumber: caseDef.caseNumber,
      caseTitle: caseDef.caseTitle,
      subtitle: caseDef.subtitle,
      location: caseDef.location,
      date: caseDef.date,
      briefDescription: caseDef.briefDescription,
      objectives: caseDef.objectives,
      coverAssetKey: caseDef.coverAssetKey ?? caseId,
      unlockRequiresCaseId: caseDef.unlockRequiresCaseId ?? null,
      exhibitCount: caseDef.evidence.length,
      witnessCount: caseDef.witnesses.length,
      unlocked: unlockedSet.has(caseId),
      completed: Boolean(progress?.completed),
      perfectCleared: Boolean(progress?.perfectCleared),
      bestScore: progress?.bestScore ?? 0,
      bestLiesIdentified: progress?.bestLiesIdentified ?? 0,
      attempts: progress?.attempts ?? 0,
    };
  });
}

export function getPublicCaseInfo(caseDef: CaseDefinition, profile?: PlayerProfile): PublicCaseInfo {
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  return {
    caseId,
    levelNumber: caseDef.levelNumber ?? 1,
    difficulty: caseDef.difficulty ?? 'Easy',
    coverAssetKey: caseDef.coverAssetKey ?? caseId,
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
      portraitStyle: w.portraitStyle ?? (caseId === DEFAULT_CASE_ID ? 'photo' : 'dossier'),
      initials: w.initials ?? w.name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase(),
      accentHue: w.accentHue ?? '#9c7c48',
    })),
    timelineEvents: caseDef.timelineEvents ?? [],
    crimeScene: buildPublicCrimeScene(caseDef, profile),
    locations: profile && caseDef.locations ? buildPublicLocations(caseDef, profile) : undefined,
    availableTools: caseDef.availableTools,
    puzzles: profile && caseDef.puzzles ? buildPublicPuzzles(caseDef, profile) : undefined,
    clueCount: caseDef.clues?.length ?? 0,
  };
}

export function getWitnessDefinition(caseDef: CaseDefinition, witnessId: WitnessId): WitnessDefinition | undefined {
  return caseDef.witnesses.find((w) => w.id === witnessId);
}

export function getEvidenceItem(caseDef: CaseDefinition, evidenceId: EvidenceId): EvidenceItem | undefined {
  return caseDef.evidence.find((e) => e.id === evidenceId);
}

export function getEvidenceLabelMap(caseDef: CaseDefinition): Record<EvidenceId, string> {
  const map: Record<EvidenceId, string> = {};
  for (const item of caseDef.evidence) {
    map[item.id] = `${item.catalogCode} — ${item.name}`;
  }
  return map;
}
