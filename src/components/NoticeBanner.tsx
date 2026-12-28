import { AlertCircle, Info, X } from 'lucide-react';

interface NoticeBannerProps {
  tone: 'error' | 'info';
  message: string;
  onDismiss?: () => void;
}

export function NoticeBanner({ tone, message, onDismiss }: NoticeBannerProps) {
  const isError = tone === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={`mb-6 flex items-start justify-between gap-4 rounded-sm border px-4 py-3 text-sm ${
        isError
          ? 'border-[#8a2835]/60 bg-[#2a1216] text-[#f3d6da]'
          : 'border-[#c6a564]/35 bg-[#1b1712] text-[#dfd1b5]'
      }`}
    >
      <div className="flex items-start gap-3">
        {isError ? (
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#e08b96]" aria-hidden="true" />
        ) : (
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#c6a564]" aria-hidden="true" />
        )}
        <p className="leading-relaxed">{message}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notice"
          className="shrink-0 p-1 opacity-75 hover:opacity-100 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
