"use client";
import { Button } from "@/components/ui";

import { Camera, Download, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client.mjs";
import { confirmablePrinting, measurementStatus } from "@/lib/measure-metrics.mjs";
import Link from "next/link";
import { startJournal } from "./scan-journal.mjs";
import { getCameraFlip, setCameraFlip } from "./orientation.mjs";
import { createCamera } from "./camera.mjs";
import { CardDescription, CardThumb, SearchDialog, languages } from "../CardPicker.jsx";
import { MeasureResults } from "./MeasureResults.jsx";

const supported = new Set(languages.map(([code]) => code));
const labels = {
  exact: "Точный выпуск",
  art: "Иллюстрация",
  ambiguous: "Нужно уточнить",
  unknown: "Совпадение не найдено",
  error: "Ошибка распознавания",
};
const sessionRows = [];

function identity(card) {
  return {
    ...(card?.printing_id ? { printing_id: card.printing_id } : {}),
    ...(card?.painting_id ? { painting_id: card.painting_id } : {}),
  };
}

async function photograph(video, flipX) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("Секунду, камера ещё запускается.");
  }
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  try {
    const context = canvas.getContext("2d");
    if (flipX) context.setTransform(-1, 0, 0, 1, canvas.width, 0);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Камера не передала кадр."));
        },
        "image/jpeg",
        0.9,
      ),
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function downloadRows(rows) {
  const url = URL.createObjectURL(
    new Blob([rows.map((row) => JSON.stringify(row)).join("\n") + "\n"], {
      type: "application/x-ndjson",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "pokelocal-observations.jsonl";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export default function Measure() {
  const video = useRef(null);
  const languageInput = useRef(null);
  const request = useRef(null);
  const camera = useRef(null);
  const frames = useRef(0);
  const journal = useRef(null);
  const [journalError, setJournalError] = useState(false);
  const [completedSession, setCompletedSession] = useState(null);
  const [cameraState, setCameraState] = useState({ phase: "idle", devices: [], device: "" });
  const [message, setMessage] = useState("Поднеси карту к камере, затем сними один кадр.");
  const [flipX, setFlip] = useState(false);
  useEffect(() => setFlip(getCameraFlip(cameraState.device)), [cameraState.device]);
  const [language, setLanguage] = useState("");
  const [glare, setGlare] = useState(false);
  const [sleeve, setSleeve] = useState(false);
  const [warm, setWarm] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [pending, setPending] = useState(null);
  const [manual, setManual] = useState(false);
  const [rows, setRows] = useState(() => [...sessionRows]);

  useEffect(() => {
    const current = createCamera(video.current, setCameraState, {
      onOpen: () => {
        journal.current ??= startJournal(api, "single", () => setJournalError(true));
        setMessage("Готов к съёмке.");
      },
      onStop: (text) => {
        request.current?.abort();
        const finished = journal.current?.end();
        if (finished)
          void finished.then((result) => {
            if (result?.session) setCompletedSession(result.session.id);
          });
        journal.current = null;
        setMessage(text || "Камера остановлена.");
      },
    });
    camera.current = current;
    const pageExit = () => current.stop();
    window.addEventListener("pagehide", pageExit);
    return () => {
      window.removeEventListener("pagehide", pageExit);
      request.current?.abort();
      void journal.current?.end();
      journal.current = null;
      current.dispose();
      if (camera.current === current) camera.current = null;
    };
  }, []);

  async function capture() {
    if (camera.current?.phase !== "live" || request.current || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setMeasuring(true);
    const started = performance.now();
    let captured = false;
    const owner = journal.current;
    try {
      const photo = await photograph(video.current, flipX);
      if (controller.signal.aborted) return;
      captured = true;
      const url = owner ? await owner.path("/api/scan") : "/api/scan";
      const result = await api(url, photo, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const card = result.candidates?.[0];
      const observedIdentity = identity(card);
      setPending({
        card,
        journal: owner,
        event: result.scan_event_id,
        observed: {
          status: measurementStatus({ status: result.status, ...observedIdentity }),
          ...observedIdentity,
          ...(card?.language ? { language: card.language } : {}),
          latency_ms: performance.now() - started,
        },
      });
      setWarm(frames.current > 0);
      frames.current++;
      setMessage("Отметь фактический результат.");
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(error.message);
      if (captured) {
        setPending({
          journal: owner,
          event: error.scan_event_id,
          observed: { status: "error", latency_ms: performance.now() - started },
        });
        setWarm(false);
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (camera.current) setMeasuring(false);
    }
  }

  function record(expected, code, kind = "confirm") {
    if (!pending) return;
    if (expected && !supported.has(code)) {
      setMessage("Выбери фактический язык карты.");
      languageInput.current?.focus();
      return;
    }
    const subsets = [expected ? code : "unknown"];
    if (glare) subsets.push("glare");
    if (sleeve) subsets.push("sleeve");
    void pending.journal?.event(expected ? kind : "unsupported", pending.event, expected);
    sessionRows.push({ expected, subsets, observed: { ...pending.observed, warm } });
    setRows([...sessionRows]);
    setPending(null);
    setManual(false);
    setMessage("Замер записан. Можно снять следующий кадр.");
  }

  const card = pending?.card;
  const live = cameraState.phase === "live";
  return (
    <section className="scanner-measure">
      <header className="scanner-heading">
        <h1>Замер распознавания</h1>
        <p>Сними один кадр и укажи, какая карта перед камерой. Замеры не изменяют коллекцию.</p>
      </header>
      <div className="scanner-workspace">
        <div className="scanner-view">
          <div className={`scan-frame${live ? " scanner-video-live" : ""}`}>
            <video
              data-correct-mirror={flipX}
              ref={video}
              autoPlay
              playsInline
              muted
              aria-label="Изображение с камеры"
            />
            <div className="scanner-finder" aria-hidden="true" />
            <div className="scanner-camera-message">
              <div role="status">{measuring ? "Распознаю карту" : message}</div>
            </div>
          </div>
          <div className="buttons">
            <Button
              variant="primary"
              onClick={capture}
              disabled={!live || measuring || Boolean(pending)}
            >
              <ScanLine size={18} aria-hidden />
              Снять один кадр
            </Button>
            <Button
              onClick={() =>
                cameraState.phase === "idle" ? camera.current?.open() : camera.current?.stop()
              }
            >
              <Camera size={18} aria-hidden />
              {cameraState.phase === "idle" ? "Включить камеру" : "Остановить"}
            </Button>
          </div>
          <section className="panel scanner-panel">
            {live && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={flipX}
                  disabled={measuring}
                  onChange={(event) => {
                    setCameraFlip(cameraState.device, event.target.checked);
                    setFlip(event.target.checked);
                  }}
                />{" "}
                Исправить зеркальный сигнал камеры
              </label>
            )}
            {cameraState.devices.length > 0 && (
              <div className="field">
                <label className="label" htmlFor="measure-device">
                  Камера
                </label>
                <span className="select is-fullwidth">
                  <select
                    id="measure-device"
                    value={cameraState.device}
                    disabled={measuring || cameraState.phase === "opening"}
                    onChange={(event) => camera.current?.switchTo(event.target.value)}
                  >
                    <option value="">Автовыбор</option>
                    {cameraState.devices.map((device, i) => (
                      <option value={device.deviceId} key={device.deviceId}>
                        {device.label || `Камера ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </span>
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor="measure-language">
                Язык физической карты
              </label>
              <span className="select is-fullwidth">
                <select
                  id="measure-language"
                  ref={languageInput}
                  value={language}
                  onChange={(event) => setLanguage(event.target.value)}
                >
                  <option value="">Выбери язык</option>
                  {languages.map(([code, label]) => (
                    <option value={code} key={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </span>
            </div>
            <div className="scanner-checks">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={glare}
                  onChange={(event) => setGlare(event.target.checked)}
                />
                Блик
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={sleeve}
                  onChange={(event) => setSleeve(event.target.checked)}
                />
                Протектор
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={warm}
                  onChange={(event) => setWarm(event.target.checked)}
                />
                После прогрева
              </label>
            </div>
          </section>
          {pending && (
            <section className="panel scanner-panel">
              <h2>{labels[pending.observed.status]}</h2>
              {card && (
                <div className="scanner-latest-card">
                  <CardThumb card={card} key={card.printing_id} />
                  <CardDescription card={card} />
                </div>
              )}
              <p className="scanner-small">
                {Math.round(pending.observed.latency_ms)} мс от кадра до ответа
              </p>
              <div className="buttons">
                {confirmablePrinting(pending.observed) && (
                  <Button
                    variant="primary"
                    onClick={() => {
                      if (language && language !== card.language)
                        setMessage("Язык отличается. Выбери фактическую карту через поиск.");
                      else record(identity(card), language || card.language);
                    }}
                  >
                    Выпуск верен
                  </Button>
                )}
                {card?.painting_id && (
                  <Button onClick={() => record({ painting_id: card.painting_id }, language)}>
                    Подтвердить только арт
                  </Button>
                )}
                <Button onClick={() => setManual(true)}>Указать верную карту</Button>
                <Button onClick={() => record(null)}>Нет поддерживаемой карты</Button>
                <Button
                  onClick={() => {
                    void pending.journal?.event("skip", pending.event);
                    setPending(null);
                    setMessage("Этот кадр пропущен.");
                  }}
                >
                  Пропустить замер
                </Button>
              </div>
            </section>
          )}
        </div>
        <MeasureResults rows={rows}>
          <Link
            href={
              completedSession
                ? "/scan-journal?session=" + encodeURIComponent(completedSession)
                : "/scan-journal"
            }
          >
            {completedSession ? "Разбор последнего сеанса" : "Журнал сканирований"}
          </Link>
          {journalError && <p>Часть данных сеанса не попала в журнал.</p>}
          <div className="buttons">
            <Button variant="primary" disabled={!rows.length} onClick={() => downloadRows(rows)}>
              <Download size={18} aria-hidden />
              Скачать JSONL
            </Button>
            <Button
              disabled={!rows.length}
              onClick={() => {
                sessionRows.pop();
                setRows([...sessionRows]);
                setMessage("Последний замер удалён.");
              }}
            >
              Отменить последний
            </Button>
          </div>
          <p className="scanner-small">
            В файле только разметка и задержки. Скачай его перед перезагрузкой страницы.
          </p>
        </MeasureResults>
      </div>
      <SearchDialog
        title="Фактическая карта"
        open={manual}
        onClose={() => setManual(false)}
        onPick={(actual) => {
          if (!supported.has(actual.language)) {
            setManual(false);
            setMessage("Для карты на другом языке выбери «Нет поддерживаемой карты».");
          } else record(identity(actual), actual.language, "choose_printing");
        }}
      />
    </section>
  );
}
