import { ArrowRight } from 'lucide-react';
import { ASSETS } from '../lib/assets';
import type { PublicCaseInfo } from '../types/game';
import { SafeImage } from './SafeImage';

interface CaseIntroPageProps {
  caseInfo: PublicCaseInfo;
  onStartCase: () => void;
}

export function CaseIntroPage({ caseInfo, onStartCase }: CaseIntroPageProps) {
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8 animate-fade-in">
      <div className="border-b archival-rule pb-6">
        <p className="font-mono text-xs tracking-[0.16em] text-[#c6a564] tabular-nums">
          CASE {caseInfo.caseNumber} · {caseInfo.date}
        </p>
        <h1 className="mt-2 font-serif text-4xl sm:text-5xl font-semibold text-[#f0eae0]">
          {caseInfo.caseTitle}
        </h1>
        <p className="mt-2 text-sm text-[#bdb2a0]">{caseInfo.location}</p>
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 space-y-8">
          <div className="overflow-hidden border archival-rule bg-[#151311]">
            <SafeImage
              src={ASSETS.heroCourtyard}
              alt={caseInfo.location}
              fallbackLabel={caseInfo.caseTitle}
              className="aspect-[16/9] w-full object-cover"
            />
          </div>

          <div>
            <h2 className="font-serif text-2xl font-medium text-[#f0eae0]">Crime Summary</h2>
            <p className="mt-3 text-base leading-relaxed text-[#cfc6b8]">
              {caseInfo.briefDescription}
            </p>
          </div>

          <div className="border-t archival-rule pt-6">
            <h2 className="font-serif text-2xl font-medium text-[#f0eae0]">Investigation Objectives</h2>
            <ol className="mt-4 space-y-3 text-sm leading-relaxed text-[#cfc6b8]">
              {caseInfo.objectives.map((objective, idx) => (
                <li key={objective} className="flex gap-4">
                  <span className="font-mono text-xs text-[#c6a564] tabular-nums pt-0.5">
                    0{idx + 1}.
                  </span>
                  <span>{objective}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <aside className="lg:col-span-5 space-y-6">
          <div className="border archival-rule bg-[#151311] p-6">
            <p className="text-xs tracking-[0.14em] text-[#c6a564]">Victim Dossier</p>
            <h2 className="mt-2 font-serif text-2xl font-semibold text-[#f0eae0]">
              {caseInfo.victim.name}
            </h2>
            <p className="mt-0.5 text-sm text-[#bdb2a0]">
              {caseInfo.victim.occupation} · Age {caseInfo.victim.age}
            </p>

            <dl className="mt-5 space-y-3 border-t archival-rule pt-4 text-sm">
              <div>
                <dt className="text-xs text-[#8c8273]">Time of Death</dt>
                <dd className="mt-0.5 font-mono text-[#dbc28c] tabular-nums">
                  {caseInfo.victim.timeOfDeathLabel}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#8c8273]">Preliminary Cause</dt>
                <dd className="mt-0.5 text-[#f0eae0] leading-relaxed">
                  {caseInfo.victim.causeSummary}
                </dd>
              </div>
            </dl>
          </div>

          <div className="border archival-rule bg-[#151311] p-6">
            <p className="text-xs tracking-[0.14em] text-[#c6a564]">Assigned Note</p>
            <p className="mt-2 font-serif text-lg italic leading-relaxed text-[#e0d6c7]">
              “{caseInfo.introNote}”
            </p>
          </div>

          <button
            type="button"
            onClick={onStartCase}
            className="flex w-full items-center justify-center gap-2 rounded-sm bg-[#6e1d27] px-6 py-3.5 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] cursor-pointer"
          >
            <span>Start Case</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </aside>
      </div>
    </div>
  );
}
