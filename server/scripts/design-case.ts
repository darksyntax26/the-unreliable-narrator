import fs from 'node:fs';
import path from 'node:path';
import { designCaseBlueprint } from '../services/caseDesignerService.js';
import type { DifficultyLevel } from '../types.js';

function readArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

async function main() {
  const theme = readArg('--theme', 'A disputed estate auction inside a hill-station library');
  const difficulty = readArg('--difficulty', 'Medium') as DifficultyLevel;
  const caseNumber = readArg('--case-number', '0431');
  const levelNumber = Number(readArg('--level', '5')) || 5;
  const outPath = readArg(
    '--out',
    path.resolve(process.cwd(), 'server', 'data', 'drafts', `case_${caseNumber}.draft.json`),
  );

  console.log(`Invoking offline Agent 4 (Case Designer) for "${theme}" (${difficulty})...`);
  const { draft, validation } = await designCaseBlueprint({
    theme,
    difficulty,
    caseNumber,
    levelNumber,
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(draft, null, 2), 'utf-8');

  if (!validation.valid) {
    console.error(`Draft saved to ${outPath}, but FAILED validation (DO NOT add to live campaign):`);
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`Draft saved to ${outPath} and passed structural validation.`);
  console.log('Perform manual editorial & logic review before registering it in server/game/caseLoader.ts.');
}

main().catch((err) => {
  console.error('[Case Designer failed]', err instanceof Error ? err.message : err);
  process.exit(1);
});
