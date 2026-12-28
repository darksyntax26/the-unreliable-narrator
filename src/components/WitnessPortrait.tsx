import { ASSETS } from '../lib/assets';
import type { WitnessProfile } from '../types/game';
import { SafeImage } from './SafeImage';

interface WitnessPortraitProps {
  witness: WitnessProfile;
  className?: string;
  size?: 'thumb' | 'card';
}

/**
 * Preserves V1's real photography for Case 0427 witnesses (Priya, Mohan, Inspector Rao)
 * and renders refined archival SVG dossier plates for Level 02–04 witnesses.
 */
export function WitnessPortrait({ witness, className = '', size = 'card' }: WitnessPortraitProps) {
  const photoSrc = ASSETS.witnesses[witness.id];
  if (photoSrc && witness.portraitStyle !== 'dossier') {
    return (
      <SafeImage
        src={photoSrc}
        alt={`Portrait of ${witness.name}`}
        fallbackLabel={witness.name}
        className={className}
      />
    );
  }

  const accent = witness.accentHue || '#9c7c48';
  const initials =
    witness.initials ||
    witness.name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase();

  if (size === 'thumb') {
    return (
      <div
        role="img"
        aria-label={`Dossier plate for ${witness.name}`}
        className={`relative flex items-center justify-center overflow-hidden border archival-rule bg-[#171412] ${className}`}
        style={{
          backgroundImage: `radial-gradient(circle at 50% 35%, ${accent}38 0%, #171412 72%)`,
        }}
      >
        <span className="font-serif text-base font-semibold tracking-wider text-[#f0eae0]">
          {initials}
        </span>
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={`Archival dossier silhouette for ${witness.name}`}
      className={`relative flex items-center justify-center overflow-hidden bg-[#14110f] ${className}`}
      style={{
        backgroundImage: `radial-gradient(circle at 50% 32%, ${accent}42 0%, #191513 55%, #0f0d0c 100%)`,
      }}
    >
      <svg
        viewBox="0 0 240 240"
        className="h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`grad-${witness.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.32" />
            <stop offset="100%" stopColor="#0e0d0c" stopOpacity="0.85" />
          </linearGradient>
        </defs>
        {/* Subtle archival grid & crosshair framing */}
        <rect x="14" y="14" width="212" height="212" fill="none" stroke={accent} strokeOpacity="0.28" strokeWidth="1" />
        <line x1="14" y1="30" x2="36" y2="30" stroke={accent} strokeOpacity="0.55" strokeWidth="1" />
        <line x1="204" y1="30" x2="226" y2="30" stroke={accent} strokeOpacity="0.55" strokeWidth="1" />
        <line x1="120" y1="14" x2="120" y2="28" stroke={accent} strokeOpacity="0.4" strokeWidth="1" />

        {/* Classic noir silhouette bust */}
        <circle cx="120" cy="96" r="34" fill={`url(#grad-${witness.id})`} stroke={accent} strokeOpacity="0.45" strokeWidth="1.2" />
        <path
          d="M52 214 C56 164, 86 144, 120 144 C154 144, 184 164, 188 214 Z"
          fill={`url(#grad-${witness.id})`}
          stroke={accent}
          strokeOpacity="0.4"
          strokeWidth="1.2"
        />

        {/* Subtle dossier monogram */}
        <circle cx="120" cy="96" r="21" fill="none" stroke="#f0eae0" strokeOpacity="0.16" strokeDasharray="3 4" />
        <text
          x="120"
          y="104"
          textAnchor="middle"
          fill="#f2ece1"
          fillOpacity="0.92"
          fontFamily="Cormorant Garamond, Georgia, serif"
          fontSize="24"
          fontWeight="600"
          letterSpacing="3"
        >
          {initials}
        </text>

        <text
          x="120"
          y="204"
          textAnchor="middle"
          fill="#c6a564"
          fillOpacity="0.72"
          fontFamily="IBM Plex Mono, monospace"
          fontSize="9"
          letterSpacing="2.4"
        >
          ARCHIVAL DOSSIER
        </text>
      </svg>
    </div>
  );
}
