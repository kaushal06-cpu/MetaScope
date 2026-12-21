interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

/**
 * Premium MetaScope sapphire-and-platinum brand mark rendered from the refined logo asset.
 */
export function BrandLogo({ size = 32, showWordmark = true, className = '' }: BrandLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <span
        className="relative inline-flex shrink-0 overflow-hidden rounded-[24%] bg-[#070B14] shadow-[0_2px_10px_-2px_rgba(37,99,235,0.45)] ring-1 ring-[#38BDF8]/30 dark:shadow-[0_2px_14px_-2px_rgba(56,189,248,0.35)] dark:ring-[#60A5FA]/35"
        style={{ width: size, height: size }}
      >
        <img
          src="/metascope-logo.png"
          alt="MetaScope logo"
          width={size}
          height={size}
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
        />
      </span>
      {showWordmark && (
        <span className="font-display text-lg font-bold tracking-tight">
          <span className="text-[#0F172A] dark:text-[#F8FAFC]">Meta</span>
          <span className="bg-gradient-to-r from-[#1D4ED8] via-[#2563EB] to-[#0891B2] bg-clip-text text-transparent dark:from-[#60A5FA] dark:via-[#7DD3FC] dark:to-[#A5F3FC]">
            Scope
          </span>
        </span>
      )}
    </span>
  );
}
