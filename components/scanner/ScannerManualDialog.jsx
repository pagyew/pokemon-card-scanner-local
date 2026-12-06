"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, langName } from "@/lib/client.mjs";
import { Button, Dialog, Notice } from "../ui.jsx";
import { CardPicker } from "../CardPicker.jsx";
import "./scanner-manual-dialog.css";

async function loadPrintingCount(card, signal) {
  const query = new URLSearchParams({ printing_id: card.printing_id });
  const { count } = await api("/api/copies/count?" + query, undefined, { signal });
  if (!Number.isSafeInteger(count) || count < 0) throw Error("Количество недоступно.");
  return count;
}

function ManualPreview({ card, revision, loadCount, blocked, onAdd }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const current = result?.revision === revision && result?.attempt === attempt ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadCount(card, signal).then(
      (count) => {
        if (!signal.aborted) setResult({ revision, attempt, count });
      },
      () => {
        if (!signal.aborted) setResult({ revision, attempt, error: true });
      },
    );
    return () => controller.abort();
  }, [card, revision, loadCount, attempt]);

  return (
    <div className="scanner-manual-copy">
      <div role="status" aria-atomic="true">
        {!current
          ? "Уточняем количество…"
          : current.error
            ? "Количество недоступно."
            : `В коллекции: ${current.count} экз.`}
      </div>
      {current?.error && (
        <Button onClick={() => setAttempt((value) => value + 1)}>Обновить количество</Button>
      )}
      <Button
        data-manual-add
        variant="primary"
        aria-disabled={blocked || undefined}
        onKeyDown={(event) => {
          if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault();
        }}
        onClick={(event) => {
          if (!blocked && event.detail <= 1) onAdd(card);
        }}
      >
        Добавить в коллекцию
      </Button>
    </div>
  );
}

function printingLabel(card) {
  return [card.name, card.number, card.set_name || card.set_code, langName(card.language)]
    .filter(Boolean)
    .join(" · ");
}

function statusMessage({ saving, retryCount, duplicate, notice }) {
  if (saving) return "Сохраняем…";
  if (retryCount) return "";
  if (duplicate) return `${printingLabel(duplicate.card)} · ${duplicate.text}`;
  switch (notice?.kind) {
    case "added":
      return `Добавлено: 1 экз. · ${printingLabel(notice.card)}`;
    case "skipped":
      return `Повтор пропущен. ${notice.text}`;
    case "undone":
      return `Добавление отменено · ${printingLabel(notice.card)}`;
    default:
      return "";
  }
}

export function ScannerManualDialog({
  view,
  onClose,
  onAdd,
  onRetry,
  onUndo,
  onResolveDuplicate,
  choices,
  loadCount = loadPrintingCount,
}) {
  const gallery = useRef(null);
  const lastAction = useRef(null);
  const { manualNotice: notice, manualDuplicate: duplicate, saving, retryCount } = view;
  const blocked = Boolean(saving || retryCount || duplicate);
  const revision = duplicate || (notice?.kind === "skipped" ? notice : view.owned);
  const status = statusMessage({ saving, retryCount, duplicate, notice });

  useLayoutEffect(() => {
    if (saving || !lastAction.current) return;
    if (!lastAction.current.isConnected && document.activeElement === document.body) {
      const wrapper = gallery.current;
      (wrapper?.querySelector("[data-manual-add]") || wrapper?.querySelector("input"))?.focus();
    }
    lastAction.current = null;
  }, [saving, notice, duplicate, retryCount]);

  if (!view.manual) return null;

  function run(action) {
    return (event) => {
      if (saving) return;
      lastAction.current = event.currentTarget;
      action();
    };
  }

  const footer = (
    <div className="scanner-manual-feedback">
      <div className="scanner-manual-announcement" role="status" aria-atomic="true">
        {status && (
          <Notice tone={!saving && notice?.kind === "added" ? "success" : "info"} announce={false}>
            {status}
          </Notice>
        )}
      </div>
      {!saving && retryCount > 0 && (
        <>
          <Notice tone="error">Ответ о сохранении не получен. Повтори сохранение.</Notice>
          <Button variant="primary" onClick={run(onRetry)}>
            Повторить сохранение
          </Button>
        </>
      )}
      {!saving && !retryCount && duplicate && (
        <div className="button-row">
          <Button variant="primary" onClick={run(() => onResolveDuplicate(true))}>
            Добавить экземпляр
          </Button>
          <Button onClick={run(() => onResolveDuplicate(false))}>Пропустить</Button>
        </div>
      )}
      {!saving && !retryCount && notice?.kind === "added" && (
        <>
          {notice.error && (
            <Notice tone="error">Не удалось отменить добавление. Повтори действие.</Notice>
          )}
          <Button onClick={run(onUndo)}>Отменить добавление</Button>
        </>
      )}
      {!saving && notice?.kind === "error" && (
        <Notice tone="error">{notice.text} Повтори действие.</Notice>
      )}
    </div>
  );

  return (
    <Dialog
      wide
      title="Добавить из каталога"
      initialFocus="input"
      onClose={onClose}
      closeDisabled={saving}
      footer={footer}
    >
      <div ref={gallery}>
        <CardPicker
          language={view.language}
          choices={choices}
          previewLocked={blocked}
          previewControls={(card) => (
            <ManualPreview
              key={card.printing_id}
              card={card}
              revision={revision}
              loadCount={loadCount}
              blocked={blocked}
              onAdd={onAdd}
            />
          )}
        />
      </div>
    </Dialog>
  );
}
