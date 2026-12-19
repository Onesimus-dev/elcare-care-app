// ─────────────────────────────────────────────────────────────
// components/Breadcrumb.tsx — Contextual breadcrumb navigation
//
// Renders an accessible breadcrumb trail. The last item is the
// current page (aria-current="page"). Intermediate items link
// back to parent routes.
//
// Usage:
//   <Breadcrumb items={[
//     { label: "Auctions", href: "/auctions" },
//     { label: "Sunset Over Sahara" },   // no href = current page
//   ]} />
// ─────────────────────────────────────────────────────────────

import Link from "next/link";
import { ChevronRight } from "lucide-react";

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

/** Returns true only for a usable, non-placeholder href. */
function isNavigableHref(href?: string): href is string {
  if (!href) return false;
  const trimmed = href.trim();
  if (trimmed === "" || trimmed === "#") return false;
  // Reject obvious placeholder routes
  if (/^\/?(placeholder|todo|tbd|undefined|null)(\/|$)/i.test(trimmed)) {
    return false;
  }
  return true;
}

export function Breadcrumb({ items, className = "" }: BreadcrumbProps) {
  if (items.length === 0) return null;

  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol
        role="list"
        className="flex flex-wrap items-center gap-1 text-sm text-white/50"
      >
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const showLink = !isLast && isNavigableHref(item.href);
          return (
            <li key={index} className="flex items-center gap-1 min-w-0">
              {index > 0 && (
                <ChevronRight
                  size={13}
                  aria-hidden="true"
                  className="shrink-0 text-white/25"
                />
              )}
              {showLink ? (
                <Link
                  href={item.href as string}
                  className="inline-flex items-center min-h-[44px] px-1 -mx-1 truncate max-w-[200px] text-white/50 hover:text-brand-400 transition-colors"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  aria-current={isLast ? "page" : undefined}
                  className={`inline-flex items-center min-h-[44px] truncate max-w-[200px] ${
                    isLast ? "text-white/90 font-medium" : "text-white/50"
                  }`}
                >
                  {item.label}
                </span>
              ) : (
                <Link
                  href={item.href}
                  className="truncate max-w-[200px] text-white/50 hover:text-brand-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-950 rounded-sm"
                >
                  {item.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
