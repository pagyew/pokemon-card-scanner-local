"use client";

import { useEffect, useRef, useState } from "react";
import { SearchDialog } from "../CardPicker.jsx";
import { ScannerAside, ScannerControls, ScannerFrame } from "./ScannerPanels.jsx";
import { createScanSession, initialScan } from "./scan-session.mjs";
import "./scanner.css";

export default function Scanner() {
  const [view, setView] = useState(initialScan);
  const session = useRef(null);
  const video = useRef(null);
  const mainAction = useRef(null);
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
  return (
    <section className={`scanner-page${running ? " camera-active" : ""}`}>
      <header className="scanner-heading">
        <h1>Сканер карт</h1>
        <p>Направь камеру на карту. Как только сканер её узнает, она появится в коллекции.</p>
      </header>
      <div className="scanner-workspace">
        <section className="scanner-view" aria-label="Камера сканера">
          <ScannerControls
            view={view}
            session={session}
            mainAction={mainAction}
            settingsAction={settingsAction}
            sectionsAction={sectionsAction}
          />
          <ScannerFrame view={view} session={session} video={video} />

          {!running && (
            <div className="scanner-onboarding">
              <h2>Как сканировать</h2>
              <p>
                Покажи одну карту целиком. Если номер не читается, поднеси карту ближе и убери блик.
              </p>
            </div>
          )}
          {view.status?.scanner === false && !running && (
            <p className="scanner-small">
              Для распознавания подготовь данные на компьютере командой <code>npm run setup</code>.
            </p>
          )}
        </section>

        <ScannerAside view={view} session={session} />
      </div>
      <SearchDialog
        title="Добавить из каталога"
        open={view.manual}
        language={view.language}
        disabled={view.saving || view.retryCount > 0}
        onClose={() => session.current?.openManual(false)}
        onPick={(card) => session.current?.manualPick(card)}
      />
    </section>
  );
}
