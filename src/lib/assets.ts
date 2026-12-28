import type { WitnessId } from '../types/game';

export const ASSETS = {
  heroCourtyard: '/src/assets/images/haveli_hero_courtyard_1798440106256.jpg',
  evidenceClock: '/src/assets/images/evidence_haveli_clock_1798440106481.jpg',
  evidenceOpener: '/src/assets/images/evidence_letter_opener_1798440106529.jpg',
  witnesses: {
    priya: '/src/assets/images/witness_priya_portrait_1798440108647.jpg',
    mohan: '/src/assets/images/witness_mohan_portrait_1798440110074.jpg',
    rao: '/src/assets/images/witness_rao_portrait_1798440109482.jpg',
  } as Record<WitnessId, string>,
} as const;
