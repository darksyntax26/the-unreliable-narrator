import { loadCampaignCases } from '../game/caseLoader.js';
import { validateCaseDefinition } from '../game/caseValidator.js';

function main() {
  const cases = loadCampaignCases();
  let failed = false;

  console.log(`Validating ${cases.length} campaign cases...\n`);
  for (const caseDef of cases) {
    const result = validateCaseDefinition(caseDef);
    if (!result.valid) {
      failed = true;
      console.error(`FAIL [${result.caseId}] Level ${caseDef.levelNumber} — ${caseDef.caseTitle}`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
    } else {
      console.log(
        `PASS [${result.caseId}] Level 0${caseDef.levelNumber} (${caseDef.difficulty}) — ${caseDef.caseTitle} | 6 statements (3 lies, 3 truths) | ${caseDef.evidence.length} exhibits | ${caseDef.witnesses.length} witnesses | ${caseDef.timelineEvents?.length ?? 0} timeline events`,
      );
      for (const warn of result.warnings) {
        console.log(`  warning: ${warn}`);
      }
    }
  }

  if (failed) {
    process.exit(1);
  }
  console.log('\nAll campaign cases passed consistency validation.');
}

main();
