/** The canvas's own small pieces, styled by `canvas.css` (`cpc-` classes). */

/** Class names joined, the falsy ones left out. */
export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

/** Skeleton rows while a page loads. Still, for reduced motion. */
export function PlanSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div
      data-testid="plans-skeleton"
      aria-busy="true"
      aria-label="Loading"
      className="cpc-skeleton"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="cpc-skeleton-row"
          style={{ width: `${90 - ((index * 17) % 40)}%` }}
        />
      ))}
    </div>
  );
}

/** A link's two loops (Lucide's `link-2`, ISC), for the Linked chip. */
export function LinkIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="lucide lucide-link-2 cpc-linked-icon"
    >
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <line x1="8" x2="16" y1="12" y2="12" />
    </svg>
  );
}
