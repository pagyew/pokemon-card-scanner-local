"use client";

import Link from "next/link";
import { ChevronDown, CircleStop, ScanLine, Search, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  CardPicker,
  CardThumb,
  ChoiceCard,
  SearchDialog,
  langName,
  languages,
} from "./CardPicker.jsx";
import { createScanSession, initialScan } from "./scan-session.mjs";
import "./scanner.css";

const sameLanguage = (card, language) => !language || language === card.language;

function ScanSettings({ view, session }) {
  return (
    <div className="scanner-settings" id="scanner-settings" hidden={!view.settings}>
      {view.devices.length > 0 && (
        <div className="field">
          <label className="label" htmlFor="scanner-device">
            Камера
          </label>
          <span className="select is-fullwidth">
            <select
              id="scanner-device"
              value={view.device}
              disabled={view.phase === "opening"}
              onChange={(event) => session.current?.switchCamera(event.target.value)}
            >
              <option value="">Автовыбор</option>
              {view.devices.map((device, index) => (
                <option value={device.deviceId} key={device.deviceId}>
                  {device.label || `Камера ${index + 1}`}
                </option>
              ))}
            </select>
          </span>
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor="scanner-language">
          Язык сканирования
        </label>
        <span className="select is-fullwidth">
          <select
            id="scanner-language"
            value={view.language}
            onChange={(event) => session.current?.setLanguage(event.target.value)}
          >
            <option value="">Все три языка</option>
            {languages.map(([code, label]) => (
              <option value={code} key={code}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="field">
        <label className="label" htmlFor="scanner-duplicates">
          Повторные карты
        </label>
        <span className="select is-fullwidth">
          <select
            id="scanner-duplicates"
            value={view.duplicatePolicy}
            disabled={view.policySaving}
            onChange={(event) => session.current?.setDuplicatePolicy(event.target.value)}
          >
            <option value="all">Добавлять каждый экземпляр</option>
            <option value="ask">Спрашивать перед добавлением</option>
            <option value="skip">Пропускать повторы</option>
          </select>
        </span>
      </div>
    </div>
  );
}

function CandidatePanel({ data, language, session, saving }) {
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
      <h2>{sameArt ? "Выбери издание" : "Какая это иллюстрация?"}</h2>
      {sameArt ? (
        <CardPicker
          painting={painting}
          language={language}
          leads={data.candidates}
          disabled={saving}
          onPick={(card) => choose(card, false)}
        />
      ) : (
        <div className="scanner-card-choices">
          {[...distinctArts.values()].slice(0, 3).map((card) => (
            <ChoiceCard
              key={card.printing_id}
              card={card}
              artOnly={Boolean(card.painting_id)}
              onPick={() => choose(card, Boolean(card.painting_id))}
              disabled={saving}
            />
          ))}
        </div>
      )}
      <div className="buttons">
        {sameArt && (
          <button
            className="button"
            type="button"
            disabled={saving}
            onClick={() => choose(best, true)}
          >
            Сохранить только иллюстрацию
          </button>
        )}
        <button className="button" type="button" onClick={() => session.current?.retake()}>
          Переснять
        </button>
        {!sameArt && (
          <button
            className="button"
            type="button"
            onClick={() => session.current?.openManual(true)}
          >
            Поиск
          </button>
        )}
      </div>
    </section>
  );
}

function LatestCard({ view, session }) {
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
      <h2>Последняя карта</h2>
      {!card ? (
        <p className="scanner-small">Здесь появится карта после первого добавления.</p>
      ) : (
        <>
          <div className="scanner-latest-card">
            <CardThumb card={card} key={card.printing_id} />
            <div>
              <strong>{card.name}</strong>
              <small>
                {copy.printing_id
                  ? `${langName(copy.language || card.language)} · ${card.number}`
                  : "Иллюстрация · выпуск уточняется"}
              </small>
              <small>
                {count} {copy.printing_id ? "экз. этого издания" : "экз. без уточнённого издания"}
              </small>
              {copy.address && <small className="scanner-pocket">{copy.address}</small>}
            </div>
          </div>
          <div className="buttons">
            {card.painting_id && (
              <button
                className="button"
                type="button"
                aria-expanded={Boolean(editionOpen)}
                onClick={() => session.current?.edit(copy)}
              >
                {editionOpen
                  ? "Скрыть издания"
                  : copy.printing_id
                    ? "Уточнить издание"
                    : "Выбрать издание"}
              </button>
            )}
            <button
              className="button"
              type="button"
              disabled={view.saving}
              onClick={() => session.current?.addOne(copy)}
            >
              Ещё одна · +1
            </button>
            <button
              className="button"
              type="button"
              disabled={view.saving}
              onClick={() => session.current?.undo(copy)}
            >
              Отменить
            </button>
          </div>
          {editionOpen && (
            <div data-scan-review className="scanner-editions">
              <CardPicker
                painting={card.painting_id}
                language={view.language}
                skip={copy.printing_id}
                disabled={view.saving}
                onPick={(selected) => session.current?.editPrinting(copy, selected)}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function DuplicatePanel({ current, saving, session }) {
  const { card, result } = current;
  return (
    <section className="panel scanner-panel scanner-review" data-scan-review>
      <h2>Добавить повтор?</h2>
      <p>
        {card.name} · уже есть {result.duplicate_count} экз.{" "}
        {result.match === "art" ? "этой иллюстрации" : "этого издания"}.
      </p>
      <div className="buttons">
        <button
          className="button is-primary"
          type="button"
          disabled={saving}
          onClick={() => session.current?.resolveDuplicate(true)}
        >
          Добавить экземпляр
        </button>
        <button
          className="button"
          type="button"
          disabled={saving}
          onClick={() => session.current?.resolveDuplicate(false)}
        >
          Пропустить
        </button>
      </div>
    </section>
  );
}

export default function Scanner() {
  const [view, setView] = useState(initialScan);
  const session = useRef(null);
  const video = useRef(null);
  const mainAction = useRef(null);

  useEffect(() => {
    const scanner = createScanSession(video.current, setView);
    session.current = scanner;
    const escape = (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.target.closest?.("dialog") &&
        scanner.closeOverlay()
      ) {
        event.preventDefault();
        mainAction.current?.focus();
      }
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      scanner.dispose();
      if (session.current === scanner) session.current = null;
    };
  }, []);

  const running = view.phase !== "idle";
  const displayedLive = view.phase === "live";
  const count = new Set(view.owned.map((copy) => copy.painting_id).filter(Boolean)).size;
  return (
    <section className={`scanner-page${running ? " camera-active" : ""}`}>
      <header className="scanner-heading">
        <h1>Сканер карт</h1>
        <p>Направь камеру на карту. Как только сканер её узнает, она появится в коллекции.</p>
      </header>
      <div className="scanner-workspace">
        <section className="scanner-view" aria-label="Камера сканера">
          <div className="scanner-toolbar">
            <div className="buttons">
              <button
                type="button"
                ref={mainAction}
                className={`button ${running ? "" : "is-primary"}`}
                onClick={() => session.current?.toggleCamera()}
              >
                {running ? (
                  <CircleStop size={18} aria-hidden />
                ) : (
                  <ScanLine size={18} aria-hidden />
                )}
                <span>{running ? "Остановить" : "Включить камеру"}</span>
              </button>
              <button
                type="button"
                className="button scanner-search-toggle"
                title="Найти вручную"
                aria-label="Найти вручную"
                onClick={() => session.current?.openManual(true)}
              >
                <Search size={18} aria-hidden />
                <span>Найти вручную</span>
              </button>
              <button
                type="button"
                className="button scanner-settings-toggle"
                title="Настройки"
                aria-label="Настройки"
                aria-expanded={view.settings}
                aria-controls="scanner-settings"
                onClick={() => session.current?.settings()}
              >
                <Settings2 size={18} aria-hidden />
                <span>Настройки</span>
              </button>
              <button
                type="button"
                className="button scanner-sections-toggle"
                aria-label="Разделы"
                aria-controls="scanner-sections"
                aria-expanded={view.sections}
                onClick={() => session.current?.sections()}
              >
                <ChevronDown size={20} aria-hidden />
              </button>
            </div>
            <ScanSettings view={view} session={session} />
            <nav
              id="scanner-sections"
              className="scanner-sections"
              hidden={!view.sections}
              aria-label="Разделы приложения"
            >
              <Link href="/collection">Коллекция</Link>
              <Link href="/pokedex">Покедекс</Link>
              <Link href="/binder">Альбомы</Link>
              <Link href="/measure">Замер распознавания</Link>
            </nav>
          </div>

          <div className={`scan-frame${displayedLive ? " scanner-video-live" : ""}`}>
            <video ref={video} autoPlay playsInline muted aria-label="Изображение с камеры" />
            <div className="scanner-finder" aria-hidden="true" />
            {!running && (
              <div className="scanner-placeholder">
                <img src="/card-spot.webp" alt="" />
              </div>
            )}
            <div className="scanner-camera-message">
              <div className="scanner-lamp">{view.lamp}</div>
              <div role="status">{view.prompt}</div>
              {view.quickCopy && (
                <button
                  type="button"
                  className="button scanner-quick"
                  disabled={view.saving}
                  aria-label={`Добавить ещё один экземпляр: ${view.quickCopy.card.name} · ${view.quickCopy.card.number}`}
                  onClick={() => session.current?.addOne(view.quickCopy)}
                >
                  +1
                </button>
              )}
            </div>
          </div>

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

        <aside className="scanner-aside">
          <p className="scanner-feedback" role="status">
            {view.message}
          </p>
          {view.duplicate && (
            <DuplicatePanel current={view.duplicate} saving={view.saving} session={session} />
          )}
          {!view.duplicate && view.candidates && (
            <CandidatePanel
              data={view.candidates}
              language={view.language}
              session={session}
              saving={view.saving}
            />
          )}
          {!view.duplicate && !view.candidates && <LatestCard view={view} session={session} />}
          <section className="panel scanner-panel scanner-history">
            <h2>В коллекции</h2>
            <p>
              {view.owned.length} экз. · {count} иллюстр.
            </p>
            <Link href="/collection">Открыть коллекцию</Link>
            <Link href="/measure">Замерить точность</Link>
          </section>
        </aside>
      </div>
      <SearchDialog
        title="Добавить из каталога"
        open={view.manual}
        language={view.language}
        disabled={view.saving}
        onClose={() => session.current?.openManual(false)}
        onPick={(card) => session.current?.manualPick(card)}
      />
    </section>
  );
}
