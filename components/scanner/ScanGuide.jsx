"use client";

import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { ScannerManualDialog } from "./ScannerManualDialog.jsx";
import { ScannerAside, ScannerControls, ScannerFrame } from "./ScannerPanels.jsx";
import { cameraDenied } from "./camera.mjs";
import { SessionCardsDialog } from "./SessionCards.jsx";
import "./scan-guide.css";

const leafeon = {
  species_ids: [470],
  name: "Leafeon",
  printing_id: "english/prismatic-evolutions/005",
  painting_id: "leafeon-d63s",
  language: "en",
  number: "5/131",
  set_name: "Prismatic Evolutions",
};
const diglett = {
  species_ids: [50],
  name: "ディグダ",
  printing_id: "japanese/double-blaze/043",
  painting_id: "diglett-gevv",
  language: "ja",
  number: "43/95",
  set_name: "ダブルブレイズ",
};
const articuno = {
  species_ids: [144],
  name: "急冻鸟",
  printing_id: "zh-hans/30th-celebration/012",
  painting_id: "articuno-79vz",
  language: "zh-Hans",
  number: "12/103",
  set_name: "30周年庆典",
};
const leafeonPrintings = [
  leafeon,
  {
    ...leafeon,
    name: "リーフィア",
    printing_id: "japanese/crimson-haze/006",
    language: "ja",
    number: "6/66",
    set_name: "クリムゾンヘイズ",
  },
  {
    ...leafeon,
    name: "叶伊布",
    printing_id: "zh-hans/blade-awakening/020",
    language: "zh-Hans",
    number: "20/204",
    set_name: "利刃猛醒",
  },
];
const manualChoices = [leafeon, diglett, articuno];
const scenarios = [
  ["saved", "Добавление"],
  ["art", "Только иллюстрация"],
  ["candidate", "Выбор иллюстрации"],
  ["multiple", "Несколько карт в кадре"],
  ["unknown", "Карта не определена"],
  ["edition", "Выбор издания"],
  ["duplicate", "Повтор"],
  ["saving", "Запись в процессе"],
  ["retry", "Сбой соединения"],
  ["permission", "Доступ к камере"],
];
const exampleDevices = [
  { deviceId: "guide-rear", label: "Задняя камера · пример" },
  { deviceId: "guide-usb", label: "USB-камера · пример" },
];
const prompts = {
  saved: "Результат готов · жду твоего выбора",
  unknown: "Результат готов · жду твоего выбора",
  art: "Результат готов · жду твоего выбора",
  candidate: "Результат готов · жду твоего выбора",
  multiple: "Результат готов · жду твоего выбора",
  edition: "Выбери издание",
  duplicate: "Реши, добавлять ли повтор",
  saving: "Сохраняем карту…",
  retry: "Ожидаем подтверждения сохранения",
  permission: "Камера остановлена",
};

function sampleCopy(id, card, artOnly) {
  return {
    id,
    card,
    printing_id: artOnly ? null : card.printing_id,
    painting_id: card.painting_id,
    address: "Альбом 1 · стр. 4 · ряд 2 · карман 1",
  };
}

const exampleCopy = sampleCopy("guide-0", leafeon, false);

export function ScanGuide() {
  const idPrefix = `${useId()}-scan-guide`;
  const toggles = useRef(null);
  const serial = useRef(1);
  const [batchOpen, setBatchOpen] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [scenario, setScenario] = useState("saved");
  const [owned, setOwned] = useState([exampleCopy]);
  const [manualNotice, setManualNotice] = useState(null);
  const countPrinting = useCallback(
    async (card) => owned.filter((copy) => copy.printing_id === card.printing_id).length,
    [owned],
  );
  const [lastCopy, setLastCopy] = useState(exampleCopy);
  const [options, setOptions] = useState({
    settings: false,
    sections: false,
    language: "",
    device: "",
    duplicatePolicy: "ask",
    manual: false,
    editId: null,
  });
  const [message, setMessage] = useState("Экземпляр добавлен.");
  const option = (key, value) => setOptions((current) => ({ ...current, [key]: value }));
  function show(next) {
    setScenario(next);
    option("confirmedId", null);
    setMessage("");
    option("editId", null);
  }
  function focusScenario() {
    requestAnimationFrame(() => toggles.current?.querySelector('[aria-pressed="true"]')?.focus());
  }
  function record(card, artOnly = false) {
    const copy = sampleCopy(`guide-${serial.current++}`, card, artOnly);
    setOwned((current) => [...current, copy]);
    setLastCopy(copy);
    show(artOnly ? "art" : "saved");
    setMessage(artOnly ? "Иллюстрация добавлена." : "Экземпляр добавлен.");
  }
  const candidates =
    scenario === "unknown"
      ? { status: "unknown", candidates: [] }
      : scenario === "candidate"
        ? { candidates: [leafeon, diglett, articuno] }
        : scenario === "multiple"
          ? { status: "ambiguous", reason: "multiple_cards", candidates: [leafeon, diglett] }
          : scenario === "edition"
            ? { candidates: leafeonPrintings }
            : null;
  const duplicateCount = owned.filter((item) => item.printing_id === leafeon.printing_id).length;
  const view = {
    ...options,
    phase: overlay ? "live" : "idle",
    lamp: overlay ? "Пример наложения" : "Камера выключена",
    prompt: prompts[scenario],
    devices: exampleDevices,
    owned,
    lastCopy,
    receiptOpen: Boolean(lastCopy && options.confirmedId !== lastCopy.id),
    saving: scenario === "saving",
    retryCount: scenario === "retry" ? 1 : 0,
    message,
    cameraError: scenario === "permission" ? cameraDenied : "",
    ...(candidates ? { candidates } : {}),
    duplicate:
      scenario === "duplicate"
        ? { card: leafeon, result: { duplicate_count: duplicateCount, match: "printing" } }
        : null,
    messageIsReceipt: Boolean(
      message && ["art", "saved"].includes(scenario) && /добавлен/.test(message),
    ),
  };
  const session = {
    current: {
      toggleCamera: () => {
        if (scenario === "permission") show("saved");
        setOverlay((current) => !current);
      },
      openManual: (open) => {
        setManualNotice(null);
        option("manual", open);
      },
      settings: () => option("settings", !options.settings),
      sections: () => option("sections", !options.sections),
      skipResult: () => {
        show("saved");
        focusScenario();
      },
      setFlip: (value) => option("flipX", value),
      setFraming: (value) => option("framing", value),
      switchCamera: (device) => option("device", device),
      setLanguage: (language) => option("language", language),
      setDuplicatePolicy: (policy) => option("duplicatePolicy", policy),
      chooseCandidate: (_data, card, artOnly) => {
        record(card, artOnly);
        focusScenario();
      },
      resolveDuplicate: (accept) => {
        if (accept) record(leafeon);
        else {
          show("saved");
          setMessage("Повтор пропущен.");
        }
        focusScenario();
      },
      retake: () => {
        show("saved");
        setMessage("Покажи карту ещё раз.");
        focusScenario();
      },
      confirm: (copy) => {
        option("confirmedId", copy.id);
        setMessage("");
      },
      subtract: (copy) => {
        const remaining = owned.filter((item) => item.id !== copy.id);
        setOwned(remaining);
        setLastCopy(remaining.at(-1) ?? null);
      },
      addOne: (copy) => record(copy.card, !copy.printing_id),
      retryCopy: () => {
        show("saved");
        setMessage("Сохранение подтверждено.");
        focusScenario();
      },
      undo: (copy) => {
        const remaining = owned.filter((item) => item.id !== copy.id);
        setOwned(remaining);
        setLastCopy(remaining.at(-1) ?? null);
        setMessage("Добавление отменено.");
        if (!remaining.length) focusScenario();
      },
      edit: (copy) => option("editId", options.editId === copy.id ? null : copy.id),
      editPrinting: (copy, card) => {
        const updated = { ...copy, printing_id: card.printing_id, card };
        setLastCopy(updated);
        setOwned((current) => current.map((item) => (item.id === copy.id ? updated : item)));
        show("saved");
        setMessage("Издание уточнено.");
        focusScenario();
      },
    },
  };
  return (
    <div
      className={`scanner-page scanner-guide-sample${overlay ? " scanner-guide-overlay" : ""}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.target.closest?.("dialog"))
          return;
        if (options.sections) option("sections", false);
        else if (options.settings) option("settings", false);
        else return;
        event.preventDefault();
        event.currentTarget
          .querySelector(options.sections ? ".scanner-sections-toggle" : ".scanner-settings-toggle")
          ?.focus();
      }}
    >
      <p className="scanner-guide-description">
        Образец интерфейса. Камера не используется, действия не меняют коллекцию.
      </p>
      <div
        className="buttons scanner-guide-scenarios"
        role="group"
        aria-label="Состояние сканера"
        ref={toggles}
      >
        {scenarios.map(([key, label]) => (
          <Button
            key={key}
            aria-pressed={key === scenario}
            onClick={() => {
              if (key === "saved" || key === "art") {
                const sample = sampleCopy(exampleCopy.id, leafeon, key === "art");
                setLastCopy(sample);
                setOwned((current) => [...current.filter((item) => item.id !== sample.id), sample]);
              }
              if (key === "duplicate" && !duplicateCount) {
                setOwned((current) => [...current, exampleCopy]);
              }
              if (key === "candidate" || key === "edition") option("language", "");
              if (key === "permission") setOverlay(false);
              show(key);
              if (key === "saved") setMessage("Экземпляр добавлен.");
              if (key === "art") setMessage("Иллюстрация добавлена.");
            }}
          >
            {label}
          </Button>
        ))}
        <Button onClick={() => setBatchOpen(true)}>Карты сеанса</Button>
      </div>
      {batchOpen && (
        <SessionCardsDialog
          copies={[
            exampleCopy,
            sampleCopy("guide-1", diglett, false),
            sampleCopy("guide-2", articuno, true),
          ]}
          onClose={() => setBatchOpen(false)}
        />
      )}
      <div className="scanner-workspace">
        <section className="scanner-view" aria-label="Образец камеры сканера">
          <ScannerControls
            view={view}
            session={session}
            idPrefix={idPrefix}
            startLabel="Показать наложение"
            stopLabel="Скрыть наложение"
          />
          <ScannerFrame view={view} />
        </section>
        <ScannerAside view={view} session={session} />
      </div>
      <ScannerManualDialog
        view={{ ...options, owned, manualNotice }}
        choices={manualChoices}
        loadCount={countPrinting}
        onClose={() => option("manual", false)}
        onAdd={(card) => {
          const copy = sampleCopy(`guide-${serial.current++}`, card, false);
          setOwned((current) => [...current, copy]);
          setManualNotice({ kind: "added", card, copyId: copy.id });
        }}
        onUndo={() => {
          setOwned((current) => current.filter((copy) => copy.id !== manualNotice.copyId));
          setManualNotice({ kind: "undone", card: manualNotice.card });
        }}
      />
    </div>
  );
}
