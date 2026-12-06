"use client";

import { captureEntryLabels } from "@/lib/capture-entry.mjs";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Download } from "lucide-react";
import { Button, Notice } from "@/components/ui.jsx";
import { api, langName, plural } from "@/lib/client.mjs";

const dateTime = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" });
const time = new Intl.DateTimeFormat("ru", { timeStyle: "medium" });
const number = new Intl.NumberFormat("ru");
const seconds = new Intl.NumberFormat("ru", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 });
const eventPath = (id) => "/api/scan-sessions/" + encodeURIComponent(id);
const hasProblem = (event) =>
  ["unknown", "ambiguous", "error", "busy", "cancelled"].includes(event.status);
const stateText = {
  exact: "Точный выпуск",
  art: "Рисунок без выпуска",
  ambiguous: "Нужно выбрать выпуск",
  unknown: "Не распознано",
  error: "Ошибка",
  busy: "Сканер занят",
  cancelled: "Запрос отменён",
};
const reasonText = {
  no_card: "Карта в кадре не найдена",
  card_cut_off: "Карта не целиком в кадре",
  multiple_cards: "В кадре несколько карт",
  visual_mismatch: "Рисунок не совпал",
  no_confident_match: "Совпадение не подтверждено",
  printing_unconfirmed: "Выпуск не подтверждён",
  check_language: "Язык не подтверждён",
  choose_printing: "Несколько возможных выпусков",
  busy: "Сканер занят",
  cancelled: "Запрос отменён",
  unavailable: "Сканер недоступен",
  invalid_request: "Некорректный запрос",
  recognition_error: "Ошибка распознавания",
};
const actionText = {
  confirm: "Подтверждена карта",
  choose_printing: "Выпуск выбран вручную",
  choose_art: "Иллюстрация выбрана вручную",
  skip: "Карта пропущена",
  plus: "Запрошен ещё один экземпляр",
  minus: "Запрошено удаление экземпляра",
  undo: "Добавление отменено",
  unsupported: "Отмечена неподдерживаемая карта",
  error: "Ошибка действия",
  add: "Экземпляр добавлен",
  resolve: "Выпуск уточнён в коллекции",
  remove: "Экземпляр удалён",
};
const filters = [
  ["all", "Все события"],
  ["scans", "Ответы сканера"],
  ["actions", "Действия и записи"],
  ["unknown", "Не распознано"],
  ["problems", "Неясное и ошибки"],
];
const asCount = (value) => number.format(value ?? 0);
const asTime = (ms) => `${seconds.format(ms / 1000)} с`;
const dateISO = (value) => new Date(value).toISOString();
const deviceName = (device) => (device === "phone" ? "Телефон" : "Компьютер");
const modeName = (mode) => (mode === "single" ? "Один кадр" : "Поток");
const isAbort = (error) => error.name === "AbortError";
const sessionPageSize = 10;

function getFilter(filter) {
  if (filter === "scans") return (event) => event.kind === "scan";
  if (filter === "actions") return (event) => event.kind !== "scan";
  if (filter === "unknown") return (event) => event.kind === "scan" && event.status === "unknown";
  if (filter === "problems") return (event) => hasProblem(event) || event.kind === "error";
  return () => true;
}

function Counts({ items }) {
  return (
    <dl className="scan-journal-counts">
      {items.map(([label, count]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{typeof count === "number" ? asCount(count) : count}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ScanJournalSummary({ summary }) {
  const heading = useId();
  const scans = summary.scans;
  const actions = summary.actions;
  const reviews = summary.reviews;
  const reasons = Object.entries(summary.reasons ?? {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);
  const scope = scans.total;
  return (
    <div className="scan-journal-summary">
      <section aria-labelledby={heading + "-response"}>
        <h3 id={heading + "-response"}>Ответы сканера</h3>
        <Counts
          items={[
            ["Запросы", scope],
            ...Object.entries(stateText).map(([key, text]) => [text, scans[key] ?? 0]),
          ]}
        />
        {scope > 0 && (
          <p className="scan-journal-muted">
            Сканер предложил выбрать выпуск в {asCount(scans.ambiguous)} из {asCount(scope)}{" "}
            запросов ({percent.format(scans.ambiguous / scope)}).
          </p>
        )}
        {summary.latency_ms?.count > 0 && (
          <p className="scan-journal-muted">
            Медиана ответа {asTime(summary.latency_ms.p50)}, 95-й процентиль{" "}
            {asTime(summary.latency_ms.p95)}.
          </p>
        )}
        {summary.preview?.capture && (
          <details className="scan-journal-capture">
            <summary>Захват кадров камерой</summary>
            <Counts
              items={[
                ["Устойчивые контуры карт", summary.preview.presentations],
                ["Начатые серии кадров", summary.preview.capture.attempts],
                ["Из них по кнопке съёмки", summary.preview.capture.manual],
                ["Серии без подходящего кадра", summary.preview.capture.discarded],
                ["Кадры, отправленные на распознавание", summary.preview.capture.submitted],
              ]}
            />
            <p className="scan-journal-muted">
              Во время ожидания подтверждения камера не начинает новые серии.
            </p>
          </details>
        )}
      </section>
      <section aria-labelledby={heading + "-reviewed"}>
        <h3 id={heading + "-reviewed"}>Ручная проверка</h3>
        <Counts
          items={[
            ["Подтверждённые или уточнённые ответы", reviews?.confirmed_requests ?? "—"],
            ["Выбор выпуска вручную", reviews?.manual_choice_requests ?? "—"],
            ["Выбор иллюстрации вручную", actions.choose_art ?? 0],
            ["Выбор без привязки к ответу", reviews?.unlinked_choices ?? "—"],
            ["Добавления в коллекцию", actions.add ?? 0],
            ["Уточнения в коллекции", actions.resolve ?? 0],
            ["Удаления из коллекции", actions.remove ?? 0],
          ]}
        />
        <p className="scan-journal-muted">
          {scope > 0 && reviews && (
            <>
              У {asCount(reviews.manual_choice_requests)} из {asCount(scope)} запросов выпуск
              выбрали вручную ({percent.format(reviews.manual_choice_requests / scope)}).{" "}
            </>
          )}
          За один запрос считается один ручной выбор. Точные ответы без ручного подтверждения
          остаются решениями сканера.
        </p>
      </section>
      {reasons.length > 0 && (
        <section aria-labelledby={heading + "-reasons"}>
          <h3 id={heading + "-reasons"}>Частые причины</h3>
          <Counts items={reasons.map(([key, count]) => [reasonText[key] ?? key, count])} />
        </section>
      )}
    </div>
  );
}

export function ScanDiagnostic({ diagnostic }) {
  if (!diagnostic) return null;
  const { observed_language, language_confidence, visual_similarity, set_code } = diagnostic;
  const identity = [
    observed_language &&
      `Язык по кадру — ${langName(observed_language)} (${percent.format(language_confidence)})`,
    visual_similarity != null &&
      `Сходство с первым рисунком — ${percent.format(visual_similarity)}`,
  ].filter(Boolean);
  const readNumber = (label, value, votes) =>
    value &&
    `${label} — ${value}${votes == null ? "" : ` (${votes} ${plural(votes, ["голос", "голоса", "голосов"])})`}`;
  const observed = [
    readNumber("Номер в углу", diagnostic.corner_number, diagnostic.corner_votes),
    readNumber("Номер по всем областям", diagnostic.general_number, diagnostic.general_votes),
    set_code && `Код набора — ${set_code}`,
  ].filter(Boolean);
  return (
    <details className="scan-journal-diagnostic scan-journal-muted">
      <summary>Признаки распознавания</summary>
      {identity.length > 0 && <p>{identity.join(". ")}.</p>}
      {observed.length > 0 && <p>{observed.join(". ")}.</p>}
    </details>
  );
}

function Timeline({ events, filter, setFilter, older, loadOlder, loading, error }) {
  const shown = events.filter(getFilter(filter));
  return (
    <section className="scan-journal-timeline" aria-labelledby="journal-events-heading">
      <h3 id="journal-events-heading">События</h3>
      <div className="field">
        <label className="label" htmlFor="journal-event-filter">
          Показать
        </label>
        <div className="control select">
          <select
            id="journal-event-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            {filters.map(([key, value]) => (
              <option key={key} value={key}>
                {value}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!shown.length && (
        <p className="scan-journal-muted">Среди загруженных событий таких пока нет.</p>
      )}
      <ol className="scan-journal-events">
        {shown.map((event) => {
          const label = event.kind === "scan" ? stateText[event.status] : actionText[event.kind];
          const reason = reasonText[event.reason];
          const record =
            event.kind === "scan" && event.status !== "exact"
              ? (event.painting_id ?? event.printing_id)
              : (event.printing_id ?? event.painting_id);
          return (
            <li key={event.id}>
              <time dateTime={dateISO(event.at_ms)}>{time.format(event.at_ms)}</time>
              <div>
                <strong>{label ?? "Событие журнала"}</strong>
                {reason && reason !== label && <p>{reason}</p>}
                {record && <p className="scan-journal-event-id">{record}</p>}
                {event.capture_entry && <p>{captureEntryLabels[event.capture_entry]}</p>}
                {event.frames_received === 2 && (
                  <p>Кадров обработано — {event.frames_used} из 2.</p>
                )}
                {event.capture_samples != null && (
                  <small className="scan-journal-muted">
                    Ракурсов в серии · {event.capture_samples}. Индекс засветки ·{" "}
                    {event.glare_score} из 1000, максимум в серии · {event.peak_glare_score}.
                  </small>
                )}
                {event.kind === "scan" && event.selected_language && (
                  <p>Язык поиска: {langName(event.selected_language)}</p>
                )}
                <ScanDiagnostic diagnostic={event.diagnostic} />
              </div>
              {event.elapsed_ms != null && (
                <span className="scan-journal-event-time">{asTime(event.elapsed_ms)}</span>
              )}
            </li>
          );
        })}
      </ol>
      {error && <Notice tone="error">{error} Попробуй загрузить ещё раз.</Notice>}
      {older != null && (
        <Button onClick={loadOlder} loading={loading}>
          Показать более ранние события
        </Button>
      )}
    </section>
  );
}

export default function ScanJournal() {
  const query = useSearchParams();
  const requested = query.get("session");
  const [list, setList] = useState(null);
  const [listError, setListError] = useState("");
  const [listPage, setListPage] = useState(null);
  const [listBusy, setListBusy] = useState(false);
  const [listRevision, setListRevision] = useState(0);
  const [detail, setDetail] = useState(null);
  const [detailError, setDetailError] = useState("");
  const [detailRevision, setDetailRevision] = useState(0);
  const [eventsError, setEventsError] = useState("");
  const [eventsBusy, setEventsBusy] = useState(false);
  const [filter, setFilter] = useState("all");
  const focusHeading = useRef(false);
  const heading = useRef(null);
  const id = requested || list?.[0]?.id;

  useEffect(() => {
    const controller = new AbortController();
    api("/api/scan-sessions?limit=" + sessionPageSize, null, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setList(result.sessions.filter((session) => session.state === "completed"));
        setListPage(result.next_before);
        setListError("");
      })
      .catch((error) => {
        if (!isAbort(error)) setListError(error.message);
      });
    return () => controller.abort();
  }, [listRevision]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    api(eventPath(id), null, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setDetail(result);
        setDetailError("");
      })
      .catch((error) => {
        if (!isAbort(error)) setDetailError(error.message);
      });
    return () => controller.abort();
  }, [id, detailRevision]);

  const selected = detail?.session.id === id ? detail : null;
  useEffect(() => {
    if (selected && focusHeading.current) {
      focusHeading.current = false;
      heading.current?.focus();
    }
  }, [selected]);

  async function loadSessions() {
    setListBusy(true);
    setListError("");
    try {
      const result = await api(
        "/api/scan-sessions?" + new URLSearchParams({ limit: sessionPageSize, before: listPage }),
      );
      setList((current) => [
        ...current,
        ...result.sessions.filter((session) => session.state === "completed"),
      ]);
      setListPage(result.next_before);
    } catch (error) {
      setListError(error.message);
    } finally {
      setListBusy(false);
    }
  }

  async function loadEvents() {
    setEventsBusy(true);
    setEventsError("");
    try {
      const result = await api(
        eventPath(id) + "?" + new URLSearchParams({ before: selected.next_before }),
      );
      setDetail((current) =>
        current?.session.id === id
          ? {
              ...current,
              events: [...current.events, ...result.events],
              next_before: result.next_before,
            }
          : current,
      );
    } catch (error) {
      setEventsError(error.message);
    } finally {
      setEventsBusy(false);
    }
  }

  return (
    <article className="scan-journal">
      <header className="page-heading">
        <h1 className="page-title">Журнал сканирования</h1>
        <p>Ответы сканера и твои действия хранятся на этом компьютере.</p>
      </header>
      <div className="scan-journal-layout">
        <nav className="scan-journal-sessions" aria-labelledby="journal-sessions-heading">
          <h2 id="journal-sessions-heading">Завершённые сеансы</h2>
          {listError && (
            <>
              <Notice tone="error">{listError}</Notice>
              <Button
                onClick={() => {
                  setListError("");
                  setListRevision((n) => n + 1);
                }}
              >
                Обновить список
              </Button>
            </>
          )}
          {list === null && !listError && <p role="status">Загружаем сеансы…</p>}
          {list?.length === 0 && (
            <p>Завершённых сеансов пока нет. Они появятся после остановки камеры.</p>
          )}
          {list?.length > 0 && (
            <ul>
              {list.map((session) => {
                const count = session.summary?.scans?.total ?? 0;
                return (
                  <li key={session.id}>
                    <Link
                      href={"/scan-journal?session=" + encodeURIComponent(session.id)}
                      scroll={false}
                      aria-current={session.id === id ? "page" : undefined}
                      onClick={(event) => {
                        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
                          return;
                        if (session.id === id && selected) heading.current?.focus();
                        else focusHeading.current = true;
                        setDetailError("");
                        setEventsError("");
                        setFilter("all");
                      }}
                    >
                      <strong>
                        <time dateTime={dateISO(session.started_at_ms)}>
                          {dateTime.format(session.started_at_ms)}
                        </time>
                      </strong>
                      <span>
                        {deviceName(session.device)} · {modeName(session.mode)}
                        {" · "}
                        {asCount(count)} {plural(count, ["запрос", "запроса", "запросов"])}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {listPage != null && (
            <Button onClick={loadSessions} loading={listBusy}>
              Показать более ранние сеансы
            </Button>
          )}
        </nav>
        {id && (
          <section className="scan-journal-detail" aria-labelledby="journal-detail-heading">
            <h2 id="journal-detail-heading" tabIndex={-1} ref={heading}>
              Сводка сеанса
            </h2>
            {detailError && (
              <>
                <Notice tone="error">{detailError}</Notice>
                <Button
                  onClick={() => {
                    setDetailError("");
                    setDetailRevision((n) => n + 1);
                  }}
                >
                  Загрузить снова
                </Button>
              </>
            )}
            {!selected && !detailError && <p role="status">Открываем сеанс…</p>}
            {selected && (
              <>
                <div className="scan-journal-session-meta">
                  <p className="scan-journal-muted">
                    <time dateTime={dateISO(selected.session.started_at_ms)}>
                      {dateTime.format(selected.session.started_at_ms)}
                    </time>
                    {" · "}
                    {deviceName(selected.session.device)} · {modeName(selected.session.mode)}
                    {" · Версия "}
                    {selected.session.version}
                    {selected.session.state === "active" ? " · Камера ещё работает" : ""}
                    {selected.session.state === "completed" && selected.summary.duration_ms > 0
                      ? " · " + asTime(selected.summary.duration_ms)
                      : ""}
                  </p>
                  <a className="button" href={eventPath(selected.session.id) + "/export"} download>
                    <Download aria-hidden size={18} />
                    Скачать JSON
                  </a>
                </div>
                <p className="scan-journal-muted">
                  Одна карта может появиться в нескольких запросах. Журнал учитывает запросы и
                  действия, по нему нельзя посчитать все карты перед камерой.
                </p>
                <ScanJournalSummary summary={selected.summary} />
                <Timeline
                  events={selected.events}
                  older={selected.next_before}
                  loadOlder={loadEvents}
                  filter={filter}
                  setFilter={setFilter}
                  loading={eventsBusy}
                  error={eventsError}
                />
              </>
            )}
          </section>
        )}
      </div>
    </article>
  );
}
