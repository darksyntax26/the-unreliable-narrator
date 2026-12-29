import { useEffect, useState } from 'react';
import { FileSearch } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

export function SafeImage({ src, alt, className = '', fallbackLabel }: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#17233a] text-[#64748b] ${className}`}
        role="img"
        aria-label={alt}
      >
        <FileSearch className="h-7 w-7 opacity-60" aria-hidden="true" />
        {fallbackLabel && (
          <span className="mt-2 px-4 text-center text-xs text-[#a3b3c9]">{fallbackLabel}</span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
