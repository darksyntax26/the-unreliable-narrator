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
      className={`mb-5 flex items-start justify-between gap-4 rounded-sm border px-4 py-3 text-sm ${
        isError
          ? 'border-[#e63956]/55 bg-[#e63956]/12 text-[#fecdd3]'
          : 'border-[#f5b841]/40 bg-[#f5b841]/10 text-[#fef3c7]'
      }`}
    >
      <div className="flex items-start gap-3">
        {isError ? (
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f4516c]" aria-hidden="true" />
        ) : (
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#f5b841]" aria-hidden="true" />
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
