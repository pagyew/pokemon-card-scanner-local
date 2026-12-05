"use client";

import Link from "next/link";
import { useState } from "react";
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
import { cameraUnavailable } from "./camera.mjs";

const sameLanguage = (card, language) => !language || language === card.language;

export function CandidatePanel({ data, language, session, saving }) {
  const candidates = data.candidates.filter((card) => sameLanguage(card, language));
  if (!candidates.length) return null;
  const best = candidates[0];
  const plausible = candidates.filter(
    (card) =>
      card === best ||
      typeof card.similarity !== "number" ||
      typeof best.similarity !== "number" ||
      best.similarity - card.similarity < 0.06,
  );
  const painting = best.painting_id;
  const sameArt = painting && plausible.every((card) => card.painting_id === painting);
  const distinctArts = new Map();
  for (const card of candidates) {
    const key = card.painting_id || card.printing_id;
    if (!distinctArts.has(key)) distinctArts.set(key, card);
  }
  const choose = (card, artOnly) => session.current?.chooseCandidate(data, card, artOnly);
  return (
    <section className="panel scanner-panel scanner-review" data-scan-review>
      <div className="scanner-review-choices">
        <h2>{sameArt ? "Выбери издание" : "Какая это иллюстрация?"}</h2>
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
        <Button onClick={() => session.current?.retake()}>Переснять</Button>
        {!sameArt && <Button onClick={() => session.current?.openManual(true)}>Поиск</Button>}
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
            <CardThumb card={card} key={card.printing_id} />
            <div className="scanner-receipt-title">
              {copy.printing_id ? (
                <CardDescription card={card} />
              ) : (
                <>
                  <strong>{card.name}</strong>
                  <small>Издание не выбрано</small>
                </>
              )}
              {copy.address && <small className="scanner-pocket">{copy.address}</small>}
            </div>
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
          </div>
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
              <span className="receipt-wide-label">{confirmationLabel}</span>
              <span className="receipt-short-label">
                {confirmed ? "Верно" : copy.printing_id ? "Верно" : "Рисунок верен"}
              </span>
            </Button>
            {card && (
              <Button
                disabled={disabled}
                aria-label={copy.printing_id ? "Уточнить издание" : "Выбрать издание"}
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
        </>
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
  settingsAction,
  sectionsAction,
  idPrefix = "scanner",
  startLabel = "Включить камеру",
  stopLabel = "Остановить",
}) {
  const running = view.phase !== "idle";
  return (
    <div className="scanner-toolbar">
      <div className="buttons">
        <Button
          ref={mainAction}
          variant={running ? "secondary" : "primary"}
          onClick={() => session.current?.toggleCamera()}
        >
          {running ? <CircleStop size={18} aria-hidden /> : <ScanLine size={18} aria-hidden />}
          <span>{running ? stopLabel : startLabel}</span>
        </Button>
        {running && (
          <Button
            className="scanner-shutter"
            disabled={view.saving || view.phase !== "live"}
            title="Снять кадр вручную"
            aria-label="Снять кадр вручную"
            onClick={() => session.current?.captureFrame()}
          >
            <Camera size={18} aria-hidden />
            <span>Снять кадр</span>
          </Button>
        )}
        <Button
          className="scanner-search-toggle"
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
        <Link href="/measure">Замер распознавания</Link>
        <Link href="/scan-journal">Журнал сканирований</Link>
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
  return (
    <div className={`scan-frame${displayedLive ? " scanner-video-live" : ""}`}>
      {video && <video ref={video} autoPlay playsInline muted aria-label="Изображение с камеры" />}
      <div className="scanner-finder" aria-hidden="true" />
      {!running && (
        <div className="scanner-placeholder">
          <img src="/card-spot.webp" alt="" />
        </div>
      )}
      <div className="scanner-camera-message">
        <div role="status" aria-atomic="true" tabIndex={-1} data-scan-status>
          {view.message && !view.messageIsReceipt ? view.message : view.prompt}
        </div>
      </div>
    </div>
  );
}

export function ScannerHistory({ owned, completedSession }) {
  const count = new Set(owned.map((copy) => copy.painting_id).filter(Boolean)).size;
  return (
    <section className="panel scanner-panel scanner-history">
      <h2>В коллекции</h2>
      <p>
        {owned.length} экз. · {count} иллюстр.
      </p>
      <Link href="/collection">Открыть коллекцию</Link>
      <Link href="/measure">Замерить точность</Link>
      <Link
        href={
          completedSession
            ? "/scan-journal?session=" + encodeURIComponent(completedSession)
            : "/scan-journal"
        }
      >
        {completedSession ? "Разбор последнего сеанса" : "Журнал сканирований"}
      </Link>
    </section>
  );
}

export function ScannerAside({ view, session }) {
  const reviewing = Boolean(view.retryCount || view.duplicate || view.candidates);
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
      {view.phase === "idle" && !reviewing && !view.messageIsReceipt && message}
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
          language={view.language}
          session={session}
          saving={view.saving}
        />
      )}
      {!reviewing && <LatestCard view={view} session={session} />}
      {reviewing && view.phase === "idle" && message}
      {view.journalError && view.phase === "idle" && (
        <Notice>Часть данных сеанса не попала в журнал.</Notice>
      )}
      <ScannerHistory owned={view.owned} completedSession={view.completedSession} />
    </aside>
  );
}
