import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

export const MAIN_CONTENT_ID = "main-content";

export function MainContent({ children }: { children: ReactNode }) {
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    // Ensure the skip target remains valid and focusable after route changes.
    const main = mainRef.current;
    if (main && !main.id) {
      main.id = MAIN_CONTENT_ID;
    }
  }, [pathname]);

  const handleSkipClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const main = mainRef.current ?? document.getElementById(MAIN_CONTENT_ID);
    if (!main) return;
    if (!main.hasAttribute("tabindex")) {
      main.setAttribute("tabindex", "-1");
    }
    main.focus({ preventScroll: true });
    main.scrollIntoView({ block: "start" });
    if (window.location.hash !== `#${MAIN_CONTENT_ID}`) {
      window.history.replaceState(null, "", `#${MAIN_CONTENT_ID}`);
    }
  };

  return (
    <>
      <a
        href={`#${MAIN_CONTENT_ID}`}
        onClick={handleSkipClick}
        className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:left-4 focus-visible:top-4 focus-visible:z-[100] focus-visible:rounded-md focus-visible:bg-white focus-visible:px-4 focus-visible:py-3 focus-visible:font-semibold focus-visible:text-gray-900 focus-visible:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
      >
        Skip to main content
      </a>
      <main
        ref={mainRef}
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="w-full focus:outline-none"
      >
        {children}
      </main>
    </>
  );
}