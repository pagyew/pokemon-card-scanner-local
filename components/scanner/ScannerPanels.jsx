"use client";

import Link from "next/link";
import { ChevronDown, CircleStop, Layers, ScanLine, Search, Settings2, Undo2 } from "lucide-react";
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

export function LatestCard({ view, session }) {
  const copy = view.lastCopy;
  const card = copy?.card;
  const editionOpen = card?.painting_id && view.editId === copy.id;
  const count = view.owned.filter((item) =>
    copy?.printing_id
      ? item.printing_id === copy.printing_id
      : !item.printing_id && item.painting_id === copy?.painting_id,
  ).length;
  return (
    <section className="panel scanner-panel scanner-latest">
      <div className="scanner-last-info">
        <h2>{view.messageIsReceipt ? view.message : "Последняя карта"}</h2>
        {!card ? (
          <p className="scanner-small">Здесь появится карта после первого добавления.</p>
        ) : (
          <div className="scanner-latest-card">
            <CardThumb card={card} key={card.printing_id} />
            <div>
              <CardDescription card={copy.printing_id ? card : { name: card.name }} />
              <small>
                {count} {copy.printing_id ? "экз. этого издания" : "экз. без уточнённого издания"}
              </small>
              {copy.address && <small className="scanner-pocket">{copy.address}</small>}
            </div>
          </div>
        )}
      </div>
      {card && (
        <div className="buttons scanner-last-actions">
          <Button
            variant="primary"
            aria-label={`Ещё одна — ${card.name}${copy.printing_id && card.number ? " · " + card.number : ""}`}
            disabled={view.saving || view.retryCount > 0}
            onClick={() => session.current?.addOne(copy)}
          >
            Ещё одна
          </Button>
          <Button
            disabled={view.saving}
            title="Отменить добавление"
            aria-label="Отменить добавление"
            onClick={() => session.current?.undo(copy)}
          >
            <Undo2 aria-hidden className="scanner-last-icon" size={20} />
            <span>Отменить</span>
          </Button>
          {card.painting_id && (
            <Button
              variant="quiet"
              title={copy.printing_id ? "Уточнить издание" : "Выбрать издание"}
              aria-haspopup="dialog"
              aria-expanded={Boolean(editionOpen)}
              aria-label={copy.printing_id ? "Уточнить издание" : "Выбрать издание"}
              onClick={() => session.current?.edit(copy)}
            >
              <Layers aria-hidden className="scanner-last-icon" size={20} />
              <span>Издание</span>
            </Button>
          )}
        </div>
      )}
      {editionOpen && (
        <Dialog wide title="Уточнить издание" onClose={() => session.current?.edit(copy)}>
          {view.message && !view.messageIsReceipt && <Notice>{view.message}</Notice>}
          <CardPicker
            painting={card.painting_id}
            selected={copy.printing_id}
            compactArt
            disabled={view.saving}
            onPick={(selected) => session.current?.editPrinting(copy, selected)}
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
        <div className="scanner-lamp">{view.lamp}</div>
        <div role="status">{view.prompt}</div>
      </div>
    </div>
  );
}

export function ScannerHistory({ owned }) {
  const count = new Set(owned.map((copy) => copy.painting_id).filter(Boolean)).size;
  return (
    <section className="panel scanner-panel scanner-history">
      <h2>В коллекции</h2>
      <p>
        {owned.length} экз. · {count} иллюстр.
      </p>
      <Link href="/collection">Открыть коллекцию</Link>
      <Link href="/measure">Замерить точность</Link>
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
      <div role="status" className="is-sr-only">
        {[view.retryCount ? retryMessage : "", view.message].filter(Boolean).join(" ")}
      </div>
      {!reviewing && !view.messageIsReceipt && message}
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
      {reviewing && message}
      <ScannerHistory owned={view.owned} />
    </aside>
  );
}
