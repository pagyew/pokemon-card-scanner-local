"use client";

import { useEffect, useRef, useState } from "react";
import { ScannerAside, ScannerControls, ScannerFrame } from "./ScannerPanels.jsx";
import { ScannerManualDialog } from "./ScannerManualDialog.jsx";
import { createScanSession, initialScan } from "./scan-session.mjs";
import { SessionCardsDialog } from "./SessionCards.jsx";
import "./scanner.css";

export default function Scanner() {
  const [view, setView] = useState(initialScan);
  const session = useRef(null);
  const video = useRef(null);
  const mainAction = useRef(null);
  const manualAction = useRef(null);
  const settingsAction = useRef(null);
  const sectionsAction = useRef(null);

  useEffect(() => {
    const scanner = createScanSession(video.current, setView);
    session.current = scanner;
    const escape = (event) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.target.closest?.("dialog")
      )
        return;
      const closed = scanner.closeOverlay();
      if (!closed) return;
      event.preventDefault();
      const trigger = { settings: settingsAction, sections: sectionsAction, camera: mainAction };
      trigger[closed].current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      scanner.dispose();
      if (session.current === scanner) session.current = null;
    };
  }, []);

  const running = view.phase !== "idle";
  const showBatch =
    view.batchOpen &&
    view.batchCopies.length > 0 &&
    !running &&
    !view.saving &&
    !view.manual &&
    !view.receiptOpen &&
    !view.candidates &&
    !view.duplicate &&
    !view.editId &&
    !view.retryCount;

  function closeManual() {
    session.current?.openManual(false);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && !document.querySelector("dialog[open]"))
        manualAction.current?.focus({ preventScroll: true });
    });
  }

  return (
    <section className={`scanner-page${running ? " camera-active" : ""}`}>
      <header className="scanner-heading">
        <h1>Сканер карт</h1>
        <p>Сканируй карты по одной. Нажми «Завершить», чтобы увидеть их по номеру в покедексе.</p>
      </header>
      <div className="scanner-workspace">
        <section className="scanner-view" aria-label="Камера сканера">
          <ScannerControls
            view={view}
            session={session}
            mainAction={mainAction}
            manualAction={manualAction}
            settingsAction={settingsAction}
            sectionsAction={sectionsAction}
          />
          <ScannerFrame view={view} video={video} />

          {view.status?.scanner === false && !running && (
            <p className="scanner-small">
              Для распознавания подготовь данные на компьютере командой <code>npm run setup</code>.
            </p>
          )}
        </section>

        <ScannerAside view={view} session={session} />
      </div>
      <ScannerManualDialog
        view={view}
        onClose={closeManual}
        onAdd={(card) => session.current?.manualPick(card)}
        onUndo={() => session.current?.undoManual()}
        onRetry={() => session.current?.retryCopy()}
        onResolveDuplicate={(accept) => session.current?.resolveManualDuplicate(accept)}
      />
      {showBatch && (
        <SessionCardsDialog
          copies={view.batchCopies}
          onClose={() => session.current?.closeBatch()}
        />
      )}
    </section>
  );
}
