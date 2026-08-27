import type { HTMLAttributes, SVGProps } from "react";
import { cn } from "@/lib/utils";

export function AlphaLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...props}
    >
      <circle cx="32" cy="10" r="5" fill="currentColor" />
      <circle cx="25" cy="23" r="5" fill="currentColor" />
      <circle cx="39" cy="23" r="5" fill="currentColor" />
      <circle cx="18" cy="36" r="5" fill="currentColor" />
      <circle cx="32" cy="36" r="5" fill="currentColor" />
      <circle cx="46" cy="36" r="5" fill="currentColor" />
      <circle cx="11" cy="49" r="5" fill="currentColor" />
      <circle cx="25" cy="49" r="5" fill="currentColor" />
      <circle cx="39" cy="49" r="5" fill="currentColor" />
      <circle cx="53" cy="49" r="5" fill="currentColor" />
    </svg>
  );
}

type AlphaLogoBadgeProps = HTMLAttributes<HTMLDivElement> & {
  logoClassName?: string;
};

export function AlphaLogoBadge({
  className,
  logoClassName,
  ...props
}: AlphaLogoBadgeProps) {
  return (
    <div
      className={cn(
        "flex size-8 items-center justify-center rounded-md bg-neutral-950 text-white shadow-xs ring-1 ring-black/5 dark:bg-white dark:text-neutral-950 dark:ring-white/10",
        className,
      )}
      {...props}
    >
      <AlphaLogo className={cn("size-5", logoClassName)} />
    </div>
  );
}
