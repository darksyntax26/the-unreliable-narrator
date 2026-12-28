import { ASSETS } from '../lib/assets';
import type { CaseSoundscape } from '../lib/audio';
import type { CaseId } from '../types/game';

export interface LevelIntroBeat {
  id: string;
  imageKey: 'establishing' | 'interior' | 'detail';
  motion: 'animate-ken-burns' | 'animate-pan-left' | 'animate-pan-right' | 'animate-push-slow';
  kicker: string;
  narration: string;
  visualHint: string;
  durationMs: number;
}

export interface LevelCinematicConfig {
  caseId: CaseId;
  soundscape: CaseSoundscape;
  soundscapeLabel: string;
  /** Subtle ambient film-grade tint layer (CSS radial/linear overlay) giving every case a unique palette */
  gradeOverlay: string;
  accentColor: string;
  tagline: string;
  establishingImage: string;
  interiorImage: string;
  detailImage: string;
  /** Central character or subject focus — truthful and spoiler-free */
  subjectRoleLabel: string;
  beats: [LevelIntroBeat, LevelIntroBeat, LevelIntroBeat];
  visualClues: string[];
}

export const LEVEL_CINEMATICS: Record<string, LevelCinematicConfig> = {
  case_0427: {
    caseId: 'case_0427',
    soundscape: 'haveli_storm',
    soundscapeLabel: 'Monsoon Storm · Pendulum Clock',
    gradeOverlay:
      'radial-gradient(circle at 24% 30%, rgba(198,145,70,0.16), transparent 52%), linear-gradient(180deg, rgba(14,11,9,0.52) 0%, rgba(14,11,9,0.22) 45%, rgba(10,9,8,0.94) 100%)',
    accentColor: '#c6a564',
    tagline: 'A storm silences a courtyard. One stopped pendulum remembers.',
    establishingImage: ASSETS.levelIntros.case_0427,
    interiorImage: ASSETS.crimeScenes.case_0427,
    detailImage: ASSETS.evidenceClock,
    subjectRoleLabel: 'Victim · Antiquarian Archivist',
    beats: [
      {
        id: '0427_1',
        imageKey: 'establishing',
        motion: 'animate-ken-burns',
        kicker: 'UDAIPUR · 14 OCTOBER · 10:15 PM',
        narration:
          'Rain battered the sandstone arches of Suryagarh Haveli long after the ground-floor study went quiet.',
        visualHint: 'Look beneath the storm lantern glow in the ground-floor study.',
        durationMs: 6500,
      },
      {
        id: '0427_2',
        imageKey: 'interior',
        motion: 'animate-pan-right',
        kicker: 'THE STUDY · SEALED AT 9:58 PM',
        narration:
          'Devraj Malhotra lies beside his teak writing desk. A household briefing is already written—neat, calm, and dangerously smooth.',
        visualHint: 'Check the desk runner, cold fireplace hearth, and service arch.',
        durationMs: 6800,
      },
      {
        id: '0427_3',
        imageKey: 'detail',
        motion: 'animate-push-slow',
        kicker: 'BEFORE YOU TRUST A WORD',
        narration:
          'Read the brass dial behind cracked glass. Six sentences wait inside this folder—and three of them were shaped to mislead you.',
        visualHint: 'Compare exact dial numerals and switchboard call records.',
        durationMs: 6800,
      },
    ],
    visualClues: ['Cracked rosewood clock glass', 'Untouched cold ash hearth', 'PBX trunk-line slip'],
  },

  case_0428: {
    caseId: 'case_0428',
    soundscape: 'train_midnight',
    soundscapeLabel: 'Night Express Rails · Distant Horn',
    gradeOverlay:
      'radial-gradient(circle at 72% 28%, rgba(190,152,96,0.14), transparent 50%), linear-gradient(180deg, rgba(8,11,18,0.62) 0%, rgba(10,12,18,0.28) 48%, rgba(9,10,13,0.95) 100%)',
    accentColor: '#d4b479',
    tagline: 'Two schedules run aboard the Deccan Mail. Only one tells the truth.',
    establishingImage: ASSETS.levelIntros.case_0428,
    interiorImage: ASSETS.crimeScenes.case_0428,
    detailImage: ASSETS.crimeScenes.case_0428_dining,
    subjectRoleLabel: 'Victim · First-Class Coach B',
    beats: [
      {
        id: '0428_1',
        imageKey: 'establishing',
        motion: 'animate-pan-left',
        kicker: 'LONAVALA GHATS · 19 NOVEMBER · 1:15 AM',
        narration:
          'Carving through monsoon fog above the viaduct, the Deccan Mail never stopped—yet someone entered Coupe B4 unseen.',
        visualHint: 'First-Class Coach B runs dark beyond the lit viaduct windows.',
        durationMs: 6500,
      },
      {
        id: '0428_2',
        imageKey: 'interior',
        motion: 'animate-ken-burns',
        kicker: 'COUPE B4 · 12:20 AM',
        narration:
          'Vikramaditya Sen collapsed inside a locked berth. Conflicting accounts echo from the vestibule to the guard’s van.',
        visualHint: 'Notice the bedside carafe, master passkey tape, and call cord.',
        durationMs: 6800,
      },
      {
        id: '0428_3',
        imageKey: 'detail',
        motion: 'animate-pan-right',
        kicker: 'DINING CAR & PANTRY LEDGER',
        narration:
          'A sleeper train keeps a printed timetable and a punch-clock record. Trust the brass receipts over hurried midnight alibis.',
        visualHint: 'Cross-check table receipts against the pantry latch window.',
        durationMs: 6800,
      },
    ],
    visualClues: ['Mechanical passkey punch tape', 'Coupe B4 bedside glassware', 'Dining car receipt chain'],
  },

  case_0429: {
    caseId: 'case_0429',
    soundscape: 'cliff_sea',
    soundscapeLabel: 'Ocean Surf · Dark Lighthouse Foghorn',
    gradeOverlay:
      'radial-gradient(circle at 50% 24%, rgba(92,130,148,0.18), transparent 54%), linear-gradient(180deg, rgba(7,12,15,0.62) 0%, rgba(7,11,14,0.32) 48%, rgba(8,10,12,0.96) 100%)',
    accentColor: '#9ec0cf',
    tagline: 'When a cliff beacon goes dark, only breakers and bearings remember.',
    establishingImage: ASSETS.levelIntros.case_0429,
    interiorImage: ASSETS.crimeScenes.case_0429,
    detailImage: ASSETS.crimeScenes.case_0429_archive,
    subjectRoleLabel: 'Missing Subject · Observatory Researcher',
    beats: [
      {
        id: '0429_1',
        imageKey: 'establishing',
        motion: 'animate-push-slow',
        kicker: 'KANYAKUMARI CLIFFS · 3 DECEMBER · 11:40 PM',
        narration:
          'At the southern edge of the sea, the observatory lantern failed without warning—leaving an empty iron jetty in the mist.',
        visualHint: 'The beacon is dark above the white surf line.',
        durationMs: 6600,
      },
      {
        id: '0429_2',
        imageKey: 'interior',
        motion: 'animate-pan-left',
        kicker: 'THE CHARTROOM · 10:50 PM',
        narration:
          'Dr. Meenakshi Iyer vanished between tide bells. Footprints fade on wet granite, yet the room still carries her trail.',
        visualHint: 'Inspect the dry wall safe, salvage ledger, and VHF receiver.',
        durationMs: 6800,
      },
      {
        id: '0429_3',
        imageKey: 'detail',
        motion: 'animate-ken-burns',
        kicker: 'GENERATOR & CISTERN ARCHIVE',
        narration:
          'A blackout never trips itself by coincidence. Follow the breaker levers and Channel 16 static to see who turned off the coast.',
        visualHint: 'Verify manual lockout strips and water-damaged watch logs.',
        durationMs: 6800,
      },
    ],
    visualClues: ['Extinguished harbor beacon', 'Marine Channel 16 silence', 'Manual breaker trip strip'],
  },

  case_0430: {
    caseId: 'case_0430',
    soundscape: 'vault_tense',
    soundscapeLabel: 'Vault Sub-Tone · Relay Switch Ticks',
    gradeOverlay:
      'radial-gradient(circle at 50% 44%, rgba(164,66,72,0.12), transparent 50%), linear-gradient(180deg, rgba(10,11,12,0.68) 0%, rgba(10,11,12,0.34) 48%, rgba(8,8,9,0.96) 100%)',
    accentColor: '#d98f96',
    tagline: 'Inside a sealed steel vault, silence itself becomes suspect.',
    establishingImage: ASSETS.levelIntros.case_0430,
    interiorImage: ASSETS.crimeScenes.case_0430,
    detailImage: ASSETS.crimeScenes.case_0430_corridor,
    subjectRoleLabel: 'Victim · Vault Chamber 7',
    beats: [
      {
        id: '0430_1',
        imageKey: 'establishing',
        motion: 'animate-push-slow',
        kicker: 'OLD SECRETARIAT, KOLKATA · 22 DECEMBER · 8:50 PM',
        narration:
          'Steel doors don’t yield without a signature, yet Justice Harishankar Chatterjee never walked out of Vault Chamber 7.',
        visualHint: 'Cold marble stairs descend toward a single lit vault threshold.',
        durationMs: 6500,
      },
      {
        id: '0430_2',
        imageKey: 'interior',
        motion: 'animate-ken-burns',
        kicker: 'CHAMBER 7 · 8:22 PM',
        narration:
          'Distrust hangs heavier than dust in this chamber. Every previous lie bent a fact—here, the author stands inside the room.',
        visualHint: 'Check the north brazier, decree draft, and magnetic lock reader.',
        durationMs: 6800,
      },
      {
        id: '0430_3',
        imageKey: 'detail',
        motion: 'animate-pan-right',
        kicker: 'OVERRIDE CORRIDOR & ANNEX LAB',
        narration:
          'Read the iron override panel under ultraviolet light. Locked rooms rarely lock themselves.',
        visualHint: 'Compare external override times against East Annex calibration logs.',
        durationMs: 6800,
      },
    ],
    visualClues: ['External Override #03 relay', 'Unlit brazier air assay', 'East Annex spectrograph run'],
  },

  case_0431: {
    caseId: 'case_0431',
    soundscape: 'hotel_fog',
    soundscapeLabel: 'Shimla Pine Wind · Hollow Corridor Echo',
    gradeOverlay:
      'radial-gradient(circle at 60% 34%, rgba(168,148,118,0.16), transparent 52%), linear-gradient(180deg, rgba(10,12,15,0.62) 0%, rgba(11,12,14,0.3) 48%, rgba(9,9,10,0.96) 100%)',
    accentColor: '#d9c49d',
    tagline: 'Between Suites 412 and 416, twelve feet vanish from the map.',
    establishingImage: ASSETS.levelIntros.case_0431,
    interiorImage: ASSETS.caseCovers.case_0431,
    detailImage: ASSETS.crimeScenes.case_0431_room414,
    subjectRoleLabel: 'Victim · Retired Surveyor',
    beats: [
      {
        id: '0431_1',
        imageKey: 'establishing',
        motion: 'animate-ken-burns',
        kicker: 'SHIMLA RIDGE · 22 NOVEMBER · 11:40 PM',
        narration:
          'Fog swallows the Grand Imperial Hotel—except one dim amber window glowing where no official floorplan draws a room.',
        visualHint: 'Count the dark shuttered bays along the upper west wing.',
        durationMs: 6600,
      },
      {
        id: '0431_2',
        imageKey: 'interior',
        motion: 'animate-pan-left',
        kicker: 'FOURTH-FLOOR WEST CORRIDOR',
        narration:
          'Suites jump from 412 straight to 416. Yet Col. Rajeshwar Oberoi collapsed inside a room the registry swore never existed.',
        visualHint: 'Examine the crooked dado seam and runner wear under UV light.',
        durationMs: 6800,
      },
      {
        id: '0431_3',
        imageKey: 'detail',
        motion: 'animate-push-slow',
        kicker: 'BEHIND THE WALLPAPER',
        narration:
          'Buildings remember alterations longer than managers do. Sweep the brass latch, match the latent ridge, and open Room 414.',
        visualHint: 'Watch for fresh varnish traces and off-book leather ledgers.',
        durationMs: 6800,
      },
    ],
    visualClues: ['Unlisted glowing upper window', 'Recessed corridor seam', 'Varnish smudge on interior latch'],
  },

  case_0432: {
    caseId: 'case_0432',
    soundscape: 'ladakh_blizzard',
    soundscapeLabel: 'High-Altitude Gale · Shortwave Carrier',
    gradeOverlay:
      'radial-gradient(circle at 46% 32%, rgba(112,138,196,0.18), transparent 54%), linear-gradient(180deg, rgba(6,10,18,0.65) 0%, rgba(8,12,20,0.3) 48%, rgba(7,9,12,0.96) 100%)',
    accentColor: '#b3c4ef',
    tagline: 'When a ridge tape sounds calm in a blizzard, listen for the cut.',
    establishingImage: ASSETS.levelIntros.case_0432,
    interiorImage: ASSETS.crimeScenes.case_0432_radio,
    detailImage: ASSETS.crimeScenes.case_0432_generator,
    subjectRoleLabel: 'Victim · Chief Meteorologist',
    beats: [
      {
        id: '0432_1',
        imageKey: 'establishing',
        motion: 'animate-pan-right',
        kicker: 'KARAKORAM RIDGE, LADAKH · 9 DECEMBER · 11:55 PM',
        narration:
          'High above the frozen pass, wind tore past the steel relay mast until Dr. Arvind Kaul’s signal vanished mid-word.',
        visualHint: 'One shack window glows beneath the shadowed antenna tower.',
        durationMs: 6600,
      },
      {
        id: '0432_2',
        imageKey: 'interior',
        motion: 'animate-ken-burns',
        kicker: 'SHORTWAVE CONTROL ROOM · 9:52 PM',
        narration:
          'The official report praises a calm late-night sign-off. The spilled oxide tape on the deck tells a sharper story.',
        visualHint: 'Look for diagonal splicing seams and cracked quartz oscillators.',
        durationMs: 6800,
      },
      {
        id: '0432_3',
        imageKey: 'detail',
        motion: 'animate-pan-left',
        kicker: 'GENERATOR & ANTENNA FEED SHED',
        narration:
          'Storms fray copper into ragged strands—they never leave mirror-flat bevels beside a pair of bench shears.',
        visualHint: 'Inspect the dry steel conduit box and diverted supply copy.',
        durationMs: 6800,
      },
    ],
    visualClues: ['Spilled magnetic oxide loop', 'Cleanly sheared coax lead', '9:46 PM shed cold-air spike'],
  },

  case_0433: {
    caseId: 'case_0433',
    soundscape: 'archive_finale',
    soundscapeLabel: 'Vaulted Rotunda · Quill & Archival Breath',
    gradeOverlay:
      'radial-gradient(circle at 50% 62%, rgba(198,165,100,0.18), transparent 46%), linear-gradient(180deg, rgba(6,8,12,0.68) 0%, rgba(9,9,11,0.34) 45%, rgba(7,6,6,0.97) 100%)',
    accentColor: '#e2c582',
    tagline: 'Six rooms taught you to doubt the voice. Tonight, it sits across the desk.',
    establishingImage: ASSETS.levelIntros.case_0433,
    interiorImage: ASSETS.caseCovers.case_0433,
    detailImage: ASSETS.crimeScenes.case_0433_desk,
    subjectRoleLabel: 'Victim · Chief Archival Inspector',
    beats: [
      {
        id: '0433_1',
        imageKey: 'establishing',
        motion: 'animate-push-slow',
        kicker: 'NEW DELHI · 28 DECEMBER · 11:59 PM',
        narration:
          'Seven crimson-tied dossiers rest beneath the moonlit oculus. Chief Inspector Satyajit Basu opened them all—and never left the rotunda.',
        visualHint: 'Every case from Udaipur to Ladakh converges on one oak table.',
        durationMs: 6800,
      },
      {
        id: '0433_2',
        imageKey: 'interior',
        motion: 'animate-ken-burns',
        kicker: 'RECURRING SIGNATURES · 0427–0432',
        narration:
          'A clock bent by two minutes. A spliced mountain reel. One tiny fracture repeating across six crimson wax borders.',
        visualHint: 'Compare the 11-o’clock wax rim chip against earlier seals.',
        durationMs: 7000,
      },
      {
        id: '0433_3',
        imageKey: 'detail',
        motion: 'animate-pan-right',
        kicker: 'THE NARRATOR’S REDACTION DESK',
        narration:
          'The pen that wrote every briefing lies still beside wet red ink. Use every tool you earned—and break the final three lies.',
        visualHint: 'Cross-check ink drying curves, stamp prints, and dictation spools.',
        durationMs: 7000,
      },
    ],
    visualClues: ['11-o’clock chipped crimson seal', '9:48 PM wet red-ink ledger', '10:19 PM dictation spool'],
  },
};

export function getLevelCinematic(caseId: CaseId): LevelCinematicConfig {
  return LEVEL_CINEMATICS[caseId] ?? LEVEL_CINEMATICS.case_0427;
}
