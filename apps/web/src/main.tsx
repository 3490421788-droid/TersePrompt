import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root container #root not found");
}

function detectTauriRuntime(): boolean {
  const win = window as unknown as {
    __TAURI__?: unknown;
    __TAURI_INTERNALS__?: unknown;
  };
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

const searchParams = new URLSearchParams(window.location.search);
const isOrbView = searchParams.get("view") === "orb";

const FloatingOrb = lazy(() => import("./desktop/FloatingOrb"));
const DesktopSpotlightApp = lazy(() => import("./desktop/DesktopSpotlightApp"));
const WebWorkbenchApp = lazy(() =>
  import("./App").then((mod) => ({ default: mod.App })),
);

function RootEntry() {
  if (isOrbView) {
    return (
      <Suspense fallback={null}>
        <FloatingOrb />
      </Suspense>
    );
  }

  if (detectTauriRuntime()) {
    return (
      <Suspense fallback={null}>
        <DesktopSpotlightApp />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={null}>
      <WebWorkbenchApp />
    </Suspense>
  );
}

createRoot(rootEl).render(
  <StrictMode>
    <RootEntry />
  </StrictMode>,
);
