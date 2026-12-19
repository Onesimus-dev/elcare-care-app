"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

export function RouteChangeAnnouncer() {
  const pathname = usePathname();
  const previousPathname = useRef<string | null>(null);
  const lastAnnouncement = useRef<string>("");
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (!pathname) return;

    if (previousPathname.current === null) {
      previousPathname.current = pathname;
      return;
    }

    if (previousPathname.current === pathname) return;

    previousPathname.current = pathname;
    const heading = document.querySelector<HTMLElement>("#main-content h1");
    const nextAnnouncement =
      heading?.textContent?.trim() || document.title?.trim() || pathname;

    if (nextAnnouncement === lastAnnouncement.current) return;
    lastAnnouncement.current = nextAnnouncement;
    setAnnouncement(nextAnnouncement);
  }, [pathname]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {announcement}
    </div>
  );
}