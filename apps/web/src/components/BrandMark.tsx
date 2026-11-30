interface BrandMarkProps {
  className?: string;
}

/**
 * TersePrompt brand mark ("Distillation Beam"):
 * Wide raw input -> compressed essence -> razor-sharp distilled AI prompt spark.
 */
export function BrandMark({ className = "h-4 w-4 shrink-0" }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Top wide bar: raw input */}
      <rect
        x="4"
        y="4.4"
        width="16"
        height="3"
        rx="1.5"
        fill="currentColor"
        opacity="0.58"
      />
      {/* Middle compressed bar: distilled structure */}
      <rect
        x="7.2"
        y="9.7"
        width="9.6"
        height="3"
        rx="1.5"
        fill="currentColor"
      />
      {/* Bottom 4-point spark: pure refined prompt signal */}
      <path
        d="M12 14.1C12.32 16.22 13.38 17.28 15.5 17.6C13.38 17.92 12.32 18.98 12 21.1C11.68 18.98 10.62 17.92 8.5 17.6C10.62 17.28 11.68 16.22 12 14.1Z"
        fill="var(--xml-tag)"
      />
    </svg>
  );
}
