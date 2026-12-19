"use client";

import { useEffect, useMemo, useState } from "react";
import { CardDescription, CardThumb } from "@/components/CardPicker.jsx";
import { Button, Dialog } from "@/components/ui";
import { api, plural } from "@/lib/client.mjs";
import { orderSessionCopies } from "@/lib/dex/session-order.mjs";
import "./session-cards.css";

const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
const sessionLabel = (session) =>
  date.format(session.started_at_ms) + " · " + (session.device === "phone" ? "Телефон" : "ПК");
const countLabel = (n) => n + " " + plural(n, ["карта", "карты", "карт"]);

function SessionList({ copies }) {
  const ordered = useMemo(() => orderSessionCopies(copies), [copies]);
  const firstUnknown = ordered.findIndex(({ number }) => number === null);
  return (
    <div className="session-cards">
      <p className="session-order">
        <strong>{countLabel(copies.length)}</strong> · По номеру в покедексе
      </p>
      <ol aria-label="Карты по номеру в покедексе">
        {ordered.map(({ copy, number, position }, index) => (
          <li key={copy.id} data-dex-number={number ?? "unknown"} data-scan-position={position}>
            {index === firstUnknown && <h3>Без номера в покедексе</h3>}
            <div className="session-entry">
              <CardThumb card={copy.card} reference={!copy.printing_id} />
              <div>
                <div className="session-numbers">
                  {number !== null && (
                    <strong>
                      <span className="is-sr-only">Номер в покедексе </span>№
                      {String(number).padStart(4, "0")}
                    </strong>
                  )}
                  <span>Добавлена {position}-й</span>
                </div>
                <CardDescription
                  card={copy.card}
                  artworkOnly={!copy.printing_id}
                  detail={!copy.printing_id && "Только иллюстрация"}
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SessionArchive() {
  const [sessions, setSessions] = useState(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const read = (url) => api(url, undefined, { signal: controller.signal });
    Promise.all([read("/api/scan-batches"), read("/api/copies")])
      .then(([history, copies]) => {
        if (controller.signal.aborted) return;
        const byId = new Map(copies.map((copy) => [copy.id, copy]));
        const available = history.sessions
          .map((session) => ({
            ...session,
            copies: session.copy_ids.map((id) => byId.get(id)).filter(Boolean),
          }))
          .filter((session) => session.copies.length);
        setSessions(available);
        setSelected(available[0]?.id ?? "");
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Не удалось загрузить сеансы.");
      });
    return () => controller.abort();
  }, [attempt]);

  if (error)
    return (
      <div className="button-row">
        <p role="alert">{error}</p>
        <Button
          onClick={() => {
            setError("");
            setAttempt(attempt + 1);
          }}
        >
          Повторить
        </Button>
      </div>
    );
  if (!sessions) return <p role="status">Загружаю сеансы…</p>;
  if (!sessions.length)
    return <p>Пока нет карт из сеансов. Включи камеру, добавь карты и нажми «Завершить».</p>;

  const current = sessions.find(({ id }) => id === selected);
  return (
    <>
      <label className="session-choice">
        Сеанс сканирования
        <span className="select is-fullwidth">
          <span className="session-current" aria-hidden="true">
            {sessionLabel(current)}
          </span>
          <select value={selected} onChange={(event) => setSelected(event.target.value)}>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {sessionLabel(session)}
              </option>
            ))}
          </select>
        </span>
      </label>
      <SessionList copies={current.copies} />
    </>
  );
}

export function SessionCardsDialog({ copies, onClose }) {
  return (
    <Dialog
      title="Карты сеанса"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Готово
        </Button>
      }
    >
      <div className="session-result">
        {copies ? <SessionList copies={copies} /> : <SessionArchive />}
      </div>
    </Dialog>
  );
}
