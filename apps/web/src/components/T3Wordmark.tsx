import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="180 214 636 516" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M 326 420 L 248 492 L 288 556 H 244 L 204 492 L 282 420 Z"
        fill="currentColor"
        opacity="0.45"
      />
      <path d="M 363 303 H 650 L 553 430 L 460 472 L 541 363 H 329 Z" fill="currentColor" />
      <path
        d="M 460 472 L 553 430 L 348 706 H 279 Z"
        className="text-brand-accent"
        fill="currentColor"
      />
      <path d="M 729 238 H 786 L 541 502 Z" className="text-brand-accent" fill="currentColor" />
      <path d="M 448 617 H 713 L 677 677 H 403 Z" fill="currentColor" />
      <path
        d="M 730 420 L 792 492 L 732 560 H 688 L 748 492 L 686 420 Z"
        className="text-brand-accent"
        fill="currentColor"
        opacity="0.85"
      />
    </svg>
  );
}
