import { useEffect, useRef, useState } from "react";

interface OrbState {
  panelOpen: boolean;
  busy: boolean;
}

interface TauriMinimalWindow {
  __TAURI__?: {
    core?: {
      invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
    event?: {
      listen?: <T>(
        event: string,
        handler: (ev: { payload: T }) => void,
      ) => Promise<() => void>;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

const DRAG_THRESHOLD_PX = 4;

function invokeOrbCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const win = window as unknown as TauriMinimalWindow;
  const fn = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  if (!fn) {
    return Promise.reject(new Error(`Tauri IPC unavailable for ${cmd}`));
  }
  return fn<T>(cmd, args);
}

/**
 * Ultra-lightweight floating orb mounted exclusively for `index.html?view=orb`.
 * Deliberately imports ZERO workbench or `@terseprompt/core` modules to keep memory
 * and startup footprint minimal inside the 68x68 transparent Tauri orb window.
 */
export default function FloatingOrb() {
  const [orbState, setOrbState] = useState<OrbState>({
    panelOpen: false,
    busy: false,
  });
  const [dragging, setDragging] = useState(false);

  const gestureRef = useRef<{
    active: boolean;
    dragStarted: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
  }>({
    active: false,
    dragStarted: false,
    pointerId: null,
    startX: 0,
    startY: 0,
  });

  useEffect(() => {
    document.documentElement.dataset.surface = "transparent";
    document.documentElement.dataset.view = "orb";

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void invokeOrbCommand<OrbState>("get_orb_state")
      .then((state) => {
        if (!disposed && state) {
          setOrbState({
            panelOpen: Boolean(state.panelOpen),
            busy: Boolean(state.busy),
          });
        }
      })
      .catch(() => {
        // Ignore outside Tauri runtime.
      });

    const win = window as unknown as TauriMinimalWindow;
    const listenFn = win.__TAURI__?.event?.listen;
    if (listenFn) {
      void listenFn<OrbState>("terseprompt://orb-state", (event) => {
        if (disposed || !event?.payload) return;
        setOrbState({
          panelOpen: Boolean(event.payload.panelOpen),
          busy: Boolean(event.payload.busy),
        });
      }).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    }

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function resetGesture() {
    gestureRef.current.active = false;
    gestureRef.current.dragStarted = false;
    gestureRef.current.pointerId = null;
    setDragging(false);
  }

  function handlePointerEnter() {
    // Capture current external foreground app before a subsequent orb click focuses the orb.
    void invokeOrbCommand<void>("capture_external_focus").catch(() => {});
  }

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    gestureRef.current = {
      active: true,
      dragStarted: false,
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture failures on synthetic events.
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const g = gestureRef.current;
    if (!g.active || g.dragStarted) return;

    const dist = Math.hypot(e.screenX - g.startX, e.screenY - g.startY);
    if (dist > DRAG_THRESHOLD_PX) {
      g.dragStarted = true;
      setDragging(true);
      if (g.pointerId !== null) {
        try {
          if (e.currentTarget.hasPointerCapture(g.pointerId)) {
            e.currentTarget.releasePointerCapture(g.pointerId);
          }
        } catch {
          // Ignore capture release errors.
        }
      }
      void invokeOrbCommand<void>("start_orb_dragging")
        .catch(() => {})
        .finally(() => {
          resetGesture();
        });
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    const g = gestureRef.current;
    if (!g.active) return;

    const wasDrag = g.dragStarted;
    if (g.pointerId !== null) {
      try {
        if (e.currentTarget.hasPointerCapture(g.pointerId)) {
          e.currentTarget.releasePointerCapture(g.pointerId);
        }
      } catch {
        // Ignore capture release errors.
      }
    }
    resetGesture();

    if (!wasDrag) {
      void invokeOrbCommand<void>("toggle_main_from_orb").catch(() => {});
    }
  }

  function handleContextMenu(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    resetGesture();
    void invokeOrbCommand<void>("show_orb_context_menu").catch(() => {});
  }

  return (
    <div className="flex h-[68px] w-[68px] items-center justify-center bg-transparent select-none overflow-hidden">
      <button
        type="button"
        aria-label="TersePrompt 悬浮球：单击打开或隐藏面板，拖动调整位置，右键打开快捷菜单"
        title="TersePrompt（单击展开 · 拖动定位 · 右键菜单）"
        data-dragging={dragging ? "true" : "false"}
        data-panel-open={orbState.panelOpen ? "true" : "false"}
        data-busy={orbState.busy ? "true" : "false"}
        onPointerEnter={handlePointerEnter}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={resetGesture}
        onContextMenu={handleContextMenu}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void invokeOrbCommand<void>("toggle_main_from_orb").catch(() => {});
          }
        }}
        className="tp-orb-btn relative flex items-center justify-center text-zinc-100 outline-none"
      >
        {/* Minimal obsidian >_ terminal glyph */}
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>

        {/* Subtle status dot when panel is expanded or LLM is busy */}
        {(orbState.panelOpen || orbState.busy) && (
          <span
            className="pointer-events-none absolute right-[7px] top-[7px] h-[6px] w-[6px] rounded-full"
            style={{
              background: orbState.busy ? "#a5b4fc" : "#34d399",
              boxShadow: orbState.busy
                ? "0 0 6px rgba(165, 180, 252, 0.85)"
                : "0 0 5px rgba(52, 211, 153, 0.75)",
            }}
          />
        )}
      </button>
    </div>
  );
}
