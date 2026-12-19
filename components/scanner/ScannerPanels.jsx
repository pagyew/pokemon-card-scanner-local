"use client";

import Link from "next/link";
import { useLayoutEffect, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  CircleStop,
  Minus,
  Plus,
  ScanLine,
  Search,
  Settings2,
  Undo2,
} from "lucide-react";
import { Button, Dialog, Notice } from "@/components/ui";
import { ScanPrintingChoices, CardDescription, CardPicker, CardThumb } from "../CardPicker.jsx";
import { ScanSettings } from "./ScanSettings.jsx";
import { unknownReasons } from "./scan-session.mjs";
import { cameraUnavailable } from "./camera.mjs";
import { previewFit, scannerViewport } from "./framing.mjs";

const sameLanguage = (card, language) => !language || language === card.language;

export function CandidatePanel({ data, language, session, saving }) {
  const candidates = data.candidates.filter((card) => sameLanguage(card, language));
  if (data.status === "unknown" || data.status === "error" || !candidates.length)
    return (
      <section className="panel scanner-panel scanner-review" data-scan-review>
        <h2>
          {data.status === "error"
            ? "Не удалось получить ответ"
            : unknownReasons[data.reason] || "Карта не определена"}
        </h2>
        <div className="buttons scanner-review-actions">
          <Button variant="primary" disabled={saving} onClick={() => session.current?.retake()}>
            Переснять
          </Button>
          <Button disabled={saving} onClick={() => session.current?.openManual(true)}>
            Поиск
          </Button>
          <Button variant="quiet" disabled={saving} onClick={() => session.current?.skipResult()}>
            Пропустить
          </Button>
        </div>
      </section>
    );
  const best = candidates[0];
  const plausible = candidates.filter(
    (card) =>
      card === best ||
      typeof card.similarity !== "number" ||
      typeof best.similarity !== "number" ||
      best.similarity - card.similarity < 0.06,
  );
  const painting = best.painting_id;
  const multipleCards = data.reason === "multiple_cards";
  const sameArt =
    !multipleCards && painting && plausible.every((card) => card.painting_id === painting);
  const distinctArts = new Map();
  for (const card of candidates) {
    const key = card.painting_id || card.printing_id;
    if (!distinctArts.has(key)) distinctArts.set(key, card);
  }
  const choose = (card, artOnly) => session.current?.chooseCandidate(data, card, artOnly);
  return (
    <section className="panel scanner-panel scanner-review" data-scan-review>
      <div className="scanner-review-choices">
        <h2>
          {multipleCards
            ? "Какую карту из кадра сохранить?"
            : sameArt
              ? "Выбери издание"
              : "Какая это иллюстрация?"}
        </h2>
        {sameArt ? (
          <ScanPrintingChoices
            painting={painting}
            language={language}
            leads={data.candidates}
            disabled={saving}
            onPick={(card) => choose(card, false)}
          />
        ) : (
          <CardPicker
            reference
            artworkOnly={multipleCards}
            choices={[...distinctArts.values()].slice(0, 3)}
            detailFor={(card) => (card.painting_id ? "Сохранится иллюстрация" : null)}
            onPick={(card) => choose(card, Boolean(card.painting_id))}
            disabled={saving}
          />
        )}
      </div>
      <div className="buttons scanner-review-actions">
        {sameArt && (
          <Button
            aria-label="Без издания, сохранить иллюстрацию"
            disabled={saving}
            onClick={() => choose(best, true)}
          >
            Без издания
          </Button>
        )}
        <Button disabled={saving} onClick={() => session.current?.retake()}>
          Переснять
        </Button>
        <Button disabled={saving} onClick={() => session.current?.openManual(true)}>
          Поиск
        </Button>
        <Button variant="quiet" disabled={saving} onClick={() => session.current?.skipResult()}>
          Пропустить
        </Button>
      </div>
    </section>
  );
}

function EditionPicker({ copy, saving, pick }) {
  const [wholeCatalog, setWholeCatalog] = useState(!copy.card?.painting_id);
  return (
    <>
      {copy.card?.painting_id && (
        <Button
          variant="quiet"
          aria-pressed={wholeCatalog}
          onClick={() => setWholeCatalog(!wholeCatalog)}
        >
          {wholeCatalog ? "Вернуться к выпускам рисунка" : "Искать другую иллюстрацию"}
        </Button>
      )}
      <CardPicker
        key={String(wholeCatalog)}
        painting={wholeCatalog ? undefined : copy.card.painting_id}
        selected={copy.printing_id}
        compactArt={!wholeCatalog}
        disabled={saving}
        onPick={pick}
      />
    </>
  );
}

export function LatestCard({ view, session }) {
  const copy = view.lastCopy;
  const card = copy?.card;
  const [previewId, setPreviewId] = useState(null);
  const editionOpen = Boolean(card && view.editId === copy.id);
  const count = view.owned.filter((item) =>
    copy?.printing_id
      ? item.printing_id === copy.printing_id
      : !item.printing_id && item.painting_id === copy?.painting_id,
  ).length;
  const confirmed = copy && view.confirmedId === copy.id;
  function returnToCamera(button) {
    const page = button.closest(".scanner-page");
    requestAnimationFrame(() => {
      if (page?.classList.contains("camera-active") && !button.getClientRects().length)
        page.querySelector("[data-scan-status]")?.focus({ preventScroll: true });
    });
  }
  const confirmationLabel = confirmed
    ? "Подтверждено"
    : copy?.printing_id
      ? "Карта верна"
      : "Рисунок верен";
  const disabled = view.saving || view.retryCount > 0;
  return (
    <section
      className={`panel scanner-panel scanner-latest${view.receiptOpen ? " has-receipt" : ""}`}
    >
      <h2 className={card ? "is-sr-only" : ""}>Последняя карта</h2>
      {!card ? (
        <p className="scanner-small">Здесь появится первая добавленная карта.</p>
      ) : (
        <>
          <div className="scanner-latest-card">
            <button
              type="button"
              className="scanner-reference"
              aria-label={`Увеличить изображение · ${card.name}`}
              aria-haspopup="dialog"
              onClick={() => setPreviewId(copy.id)}
            >
              <CardThumb card={card} key={card.printing_id} reference={!copy.printing_id} />
            </button>
            <div className="scanner-receipt-title">
              {copy.printing_id ? (
                <CardDescription card={card} />
              ) : (
                <>
                  <strong>{card.name}</strong>
                  <small>Издание не выбрано</small>
                </>
              )}
              {!view.receiptOpen && confirmed && <small>Подтверждено</small>}
              {copy.address && <small className="scanner-pocket">{copy.address}</small>}
            </div>
            {view.receiptOpen && (
              <div className="scanner-counter" role="group" aria-label="Количество экземпляров">
                <Button
                  variant="quiet"
                  title="Убрать один экземпляр"
                  aria-label="Убрать один экземпляр"
                  disabled={disabled || !count}
                  onClick={() => session.current?.subtract(copy)}
                >
                  <Minus size={16} aria-hidden />
                </Button>
                <output aria-label="Экземпляров в коллекции">{count}</output>
                <Button
                  variant="quiet"
                  title="Добавить один экземпляр"
                  aria-label="Добавить один экземпляр"
                  disabled={disabled}
                  onClick={() => session.current?.addOne(copy)}
                >
                  <Plus size={16} aria-hidden />
                </Button>
              </div>
            )}
          </div>
          {view.receiptOpen && (
            <div className="buttons scanner-last-actions">
              <Button
                variant="primary"
                aria-label={confirmationLabel}
                disabled={disabled || confirmed}
                onClick={(event) => {
                  const button = event.currentTarget;
                  session.current?.confirm(copy);
                  returnToCamera(button);
                }}
              >
                <Check aria-hidden size={16} />
                <span>{confirmationLabel}</span>
              </Button>
              {card && (
                <Button
                  disabled={disabled}
                  aria-label="Уточнить издание"
                  aria-haspopup="dialog"
                  aria-expanded={Boolean(editionOpen)}
                  onClick={() => session.current?.edit(copy)}
                >
                  <span className="receipt-wide-label">Уточнить издание</span>
                  <span className="receipt-short-label">Уточнить</span>
                </Button>
              )}
              <Button
                className="scanner-undo"
                variant="quiet"
                disabled={disabled}
                title="Отменить добавление"
                aria-label="Отменить добавление"
                onClick={() => session.current?.undo(copy)}
              >
                <Undo2 size={17} aria-hidden />
                <span>Отменить</span>
              </Button>
            </div>
          )}
        </>
      )}
      {copy && previewId === copy.id && (
        <Dialog title={card.name} onClose={() => setPreviewId(null)}>
          <CardThumb card={card} large reference={!copy.printing_id} />
        </Dialog>
      )}
      {editionOpen && (
        <Dialog wide title="Уточнить издание" onClose={() => session.current?.edit(copy)}>
          {view.message && !view.messageIsReceipt && <Notice>{view.message}</Notice>}
          <EditionPicker
            copy={copy}
            saving={view.saving}
            pick={(selected) => session.current?.editPrinting(copy, selected)}
          />
        </Dialog>
      )}
    </section>
  );
}

export function DuplicatePanel({ current, saving, session }) {
  const { card, result } = current;
  return (
    <section className="panel scanner-panel scanner-review" data-scan-review>
      <h2>Добавить повтор?</h2>
      <CardThumb card={card} reference={current.artOnly} />
      <p>
        {card.name} · уже есть {result.duplicate_count} экз.{" "}
        {result.match === "art" ? "этой иллюстрации" : "этого издания"}.
      </p>
      <div className="buttons">
        <Button
          variant="primary"

          disabled={saving}
          onClick={() => session.current?.resolveDuplicate(true)}
        >
          Добавить экземпляр
        </Button>
        <Button disabled={saving} onClick={() => session.current?.resolveDuplicate(false)}>
          Пропустить
        </Button>
      </div>
    </section>
  );
}

export function ScannerControls({
  view,
  session,
  mainAction,
  manualAction,
  settingsAction,
  sectionsAction,
  idPrefix = "scanner",
  startLabel = "Включить камеру",
  stopLabel = "Остановить",
}) {
  const running = view.phase !== "idle";
  const finish = running && view.batchCopies?.length > 0;
  const finishLabel = finish ? "Завершить и отсортировать по номеру в покедексе" : undefined;
  return (
    <div className="scanner-toolbar">
      <div className="buttons">
        <Button
          ref={mainAction}
          title={finishLabel}
          aria-label={finishLabel}
          variant={running ? "secondary" : "primary"}
          onClick={() => session.current?.toggleCamera()}
        >
          {running ? <CircleStop size={18} aria-hidden /> : <ScanLine size={18} aria-hidden />}
          <span>{finish ? "Завершить" : running ? stopLabel : startLabel}</span>
        </Button>
        {running && (
          <Button
            className="scanner-shutter"
            disabled={
              view.saving ||
              view.phase !== "live" ||
              view.recognizing ||
              Boolean(view.receiptOpen || view.candidates || view.duplicate)
            }
            title="Снять кадр вручную"
            aria-label="Снять кадр вручную"
            onClick={() => session.current?.captureFrame()}
          >
            <Camera size={18} aria-hidden />
            <span>Снять кадр</span>
          </Button>
        )}
        <Button
          ref={manualAction}
          className="scanner-search-toggle"
          disabled={
            view.recognizing ||
            view.saving ||
            Boolean(view.receiptOpen || view.duplicate || view.retryCount)
          }
          title="Найти вручную"
          aria-label="Найти вручную"
          onClick={() => session.current?.openManual(true)}
        >
          <Search size={18} aria-hidden />
          <span>Найти вручную</span>
        </Button>
        <Button
          ref={settingsAction}
          className="scanner-settings-toggle"
          title="Настройки"
          aria-label="Настройки"
          aria-expanded={view.settings}
          aria-controls={`${idPrefix}-settings`}
          onClick={() => session.current?.settings()}
        >
          <Settings2 size={18} aria-hidden />
          <span>Настройки</span>
        </Button>
        <Button
          ref={sectionsAction}
          className="scanner-sections-toggle"
          aria-label="Разделы"
          aria-controls={`${idPrefix}-sections`}
          aria-expanded={view.sections}
          onClick={() => session.current?.sections()}
        >
          <ChevronDown size={20} aria-hidden />
        </Button>
      </div>
      <ScanSettings
        idPrefix={idPrefix}
        view={view}
        changeFlip={(value) => session.current?.setFlip(value)}
        changeFraming={(value) => session.current?.setFraming(value)}
        changeDevice={(id) => session.current?.switchCamera(id)}
        changeLanguage={(value) => session.current?.setLanguage(value)}
        changeDuplicates={(value) => session.current?.setDuplicatePolicy(value)}
      />
      <nav
        id={`${idPrefix}-sections`}
        className="scanner-sections"
        hidden={!view.sections}
        aria-label="Разделы приложения"
      >
        <Link href="/collection">Коллекция</Link>
        <Link href="/pokedex">Покедекс</Link>
        <Link href="/binder">Альбомы</Link>
      </nav>
      {view.cameraError && (
        <div className="mt-3">
          <Notice tone="error">
            {view.cameraError}
            {view.cameraError === cameraUnavailable && (
              <>
                {" "}
                <Link href="/connect">Настроить подключение</Link>
              </>
            )}
          </Notice>
        </div>
      )}
    </div>
  );
}

export function ScannerFrame({ view, video }) {
  const running = view.phase !== "idle";
  const displayedLive = view.phase === "live";
  useLayoutEffect(() => {
    const element = video?.current;
    if (!element || !displayedLive) return;
    const viewport = matchMedia(scannerViewport);
    const frame = element.parentElement;
    function resize() {
      const fit = previewFit(element, viewport.matches, view.framing);
      element.style.objectFit = fit;
      frame.dataset.fit = fit;
      if (fit === "contain" && element.videoWidth && element.videoHeight) {
        const height = Math.min(
          element.clientHeight,
          (element.clientWidth * element.videoHeight) / element.videoWidth,
        );
        frame.style.setProperty("--finder-picture-limit", (height * 0.75 * 63) / 88 + "px");
      }
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    viewport.addEventListener("change", resize);
    element.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("change", resize);
      element.removeEventListener("resize", resize);
      element.style.removeProperty("object-fit");
      frame.style.removeProperty("--finder-picture-limit");
      delete frame.dataset.fit;
    };
  }, [video, displayedLive, view.framing]);
  return (
    <div className={`scan-frame${displayedLive ? " scanner-video-live" : ""}`}>
      {video && (
        <video
          data-correct-mirror={Boolean(view.flipX)}
          ref={video}
          autoPlay
          playsInline
          muted
          aria-label="Изображение с камеры"
        />
      )}
      <div className="scanner-finder" aria-hidden="true" />
      {!running && (
        <div className="scanner-placeholder">
          <img src="/card-spot.webp" alt="" />
        </div>
      )}
      <div className="scanner-camera-message">
        <div role="status" aria-atomic="true" tabIndex={-1} data-scan-status>
          {view.recognizing && <span className="scanner-loading" aria-hidden="true" />}
          {view.message && !view.messageIsReceipt ? view.message : view.prompt}
        </div>
      </div>
    </div>
  );
}

export function ScannerAside({ view, session }) {
  const reviewing = Boolean(view.retryCount || view.duplicate || view.candidates);
  const showReceipt = view.receiptOpen || (view.phase !== "idle" && view.lastCopy);
  const showMessage = view.phase === "idle" && view.message && !view.messageIsReceipt;
  if (!reviewing && !showReceipt && !showMessage) return null;
  const retryMessage = "Ответ о сохранении не получен.";
  const message = view.message && (
    <div aria-hidden="true">
      <Notice>{view.message}</Notice>
    </div>
  );
  return (
    <aside className={`scanner-aside${reviewing ? " scanner-aside-reviewing" : ""}`}>
      <div role={view.phase === "idle" ? "status" : undefined} className="is-sr-only">
        {[view.retryCount ? retryMessage : "", view.message].filter(Boolean).join(" ")}
      </div>
      {!reviewing && showMessage && message}
      {view.retryCount > 0 && (
        <section className="panel scanner-panel" aria-label="Восстановление сохранения">
          <div aria-hidden="true">
            <Notice>{retryMessage}</Notice>
          </div>
          <div className="buttons">
            <Button disabled={view.saving} onClick={() => session.current?.retryCopy()}>
              Повторить сохранение{view.retryCount > 1 ? ` · ${view.retryCount}` : ""}
            </Button>
          </div>
        </section>
      )}
      {!view.retryCount && view.duplicate && (
        <DuplicatePanel current={view.duplicate} saving={view.saving} session={session} />
      )}
      {!view.retryCount && !view.duplicate && view.candidates && (
        <CandidatePanel
          data={view.candidates}
          language={view.candidates.language ?? view.language}
          session={session}
          saving={view.saving}
        />
      )}
      {!reviewing && showReceipt && <LatestCard view={view} session={session} />}
      {reviewing && view.phase === "idle" && message}
    </aside>
  );
}
