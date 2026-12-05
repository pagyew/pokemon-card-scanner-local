"use client";

import { Camera, Download, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client.mjs";
import { createCamera } from "./camera.mjs";
import { CardThumb, SearchDialog, langName, languages } from "./CardPicker.jsx";
import "./scanner.css";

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

async function photograph(video) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("Секунду, камера ещё запускается.");
  }
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  try {
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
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

const percent = (n, d) =>
  d
    ? new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 }).format(n / d)
    : "—";

function stats(rows) {
  let accepted = 0,
    correctPrint = 0,
    correctArt = 0,
    falseAccept = 0,
    errors = 0;
  for (const { observed, expected } of rows) {
    if (observed.status === "error") errors++;
    if (observed.status !== "exact" && observed.status !== "art") continue;
    accepted++;
    if (!expected) falseAccept++;
    else if (observed.status === "exact" && expected.printing_id) {
      if (observed.printing_id === expected.printing_id) correctPrint++;
      else falseAccept++;
    } else if (expected.painting_id && observed.painting_id) {
      if (observed.painting_id !== expected.painting_id) falseAccept++;
      else if (observed.status === "art") correctArt++;
    }
  }
  const timings = rows
    .filter((row) => row.observed.warm && row.observed.status !== "error")
    .map((row) => row.observed.latency_ms)
    .sort((a, b) => a - b);
  const known = rows.filter((row) => row.expected?.printing_id).length;
  const count = timings.length;
  const mid = Math.floor(count / 2);
  return [
    [
      "Точный выпуск без уточнения",
      known ? `${correctPrint} из ${known} · ${percent(correctPrint, known)}` : "—",
    ],
    ["Только верная иллюстрация", String(correctArt)],
    ["Ошибочные добавления", String(falseAccept)],
    ["Точность всех автодобавлений", percent(correctPrint + correctArt, accepted)],
    ...(errors ? [["Ошибки запроса", String(errors)]] : []),
    ...(count
      ? [
          [
            "Медиана после прогрева",
            `${Math.round((timings[Math.floor((count - 1) / 2)] + timings[mid]) / 2)} мс`,
          ],
          [
            "95-й процентиль после прогрева",
            `${Math.round(timings[Math.ceil(0.95 * count) - 1])} мс`,
          ],
        ]
      : []),
  ];
}

export default function Measure() {
  const video = useRef(null);
  const languageInput = useRef(null);
  const request = useRef(null);
  const camera = useRef(null);
  const frames = useRef(0);
  const [cameraState, setCameraState] = useState({ phase: "idle", devices: [], device: "" });
  const [message, setMessage] = useState("Поднеси карту к камере, затем сними один кадр.");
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
      onOpen: () => setMessage("Помести одну карту в рамку и сними кадр."),
      onStop: (text) => {
        request.current?.abort();
        setMessage(text || "Камера остановлена.");
      },
    });
    camera.current = current;
    return () => {
      request.current?.abort();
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
    try {
      const photo = await photograph(video.current);
      if (controller.signal.aborted) return;
      captured = true;
      const result = await api("/api/scan", photo, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const card = result.candidates?.[0];
      let status = Object.hasOwn(labels, result.status) ? result.status : "error";
      if ((status === "exact" && !card?.printing_id) || (status === "art" && !card?.painting_id))
        status = "error";
      setPending({
        card,
        observed: { status, ...identity(card), latency_ms: performance.now() - started },
      });
      setWarm(frames.current > 0);
      frames.current++;
      setMessage("Отметь фактический результат.");
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(error.message);
      if (captured) {
        setPending({ observed: { status: "error", latency_ms: performance.now() - started } });
        setWarm(false);
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (camera.current) setMeasuring(false);
    }
  }

  function record(expected, code) {
    if (!pending) return;
    if (expected && !supported.has(code)) {
      setMessage("Выбери фактический язык карты.");
      languageInput.current?.focus();
      return;
    }
    const subsets = [expected ? code : "unknown"];
    if (glare) subsets.push("glare");
    if (sleeve) subsets.push("sleeve");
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
            <video ref={video} autoPlay playsInline muted aria-label="Изображение с камеры" />
            <div className="scanner-finder" aria-hidden="true" />
            <div className="scanner-camera-message">
              <div className="scanner-lamp">
                {measuring
                  ? "Распознавание"
                  : live
                    ? "Камера включена"
                    : cameraState.phase === "opening"
                      ? "Подключаем камеру"
                      : "Камера выключена"}
              </div>
            </div>
          </div>
          <div className="buttons">
            <button
              type="button"
              className="button is-primary"
              onClick={capture}
              disabled={!live || measuring || Boolean(pending)}
            >
              <ScanLine size={18} aria-hidden />
              Снять один кадр
            </button>
            <button
              type="button"
              className="button"
              onClick={() =>
                cameraState.phase === "idle" ? camera.current?.open() : camera.current?.stop()
              }
            >
              <Camera size={18} aria-hidden />
              {cameraState.phase === "idle" ? "Включить камеру" : "Остановить"}
            </button>
          </div>
          <section className="panel scanner-panel">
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
            <p role="status">{message}</p>
          </section>
          {pending && (
            <section className="panel scanner-panel">
              <h2>{labels[pending.observed.status]}</h2>
              {card && (
                <div className="scanner-latest-card">
                  <CardThumb card={card} key={card.printing_id} />
                  <div>
                    <strong>{card.name}</strong>
                    <small>
                      {langName(card.language)} · {card.set_name} {card.number}
                    </small>
                  </div>
                </div>
              )}
              <p className="scanner-small">
                {Math.round(pending.observed.latency_ms)} мс от кадра до ответа
              </p>
              <div className="buttons">
                {card?.printing_id && (
                  <button
                    className="button is-primary"
                    type="button"
                    onClick={() => {
                      if (language && language !== card.language)
                        setMessage("Язык отличается. Выбери фактическую карту через поиск.");
                      else record(identity(card), language || card.language);
                    }}
                  >
                    Выпуск верен
                  </button>
                )}
                {card?.painting_id && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => record({ painting_id: card.painting_id }, language)}
                  >
                    Подтвердить только арт
                  </button>
                )}
                <button type="button" className="button" onClick={() => setManual(true)}>
                  Указать верную карту
                </button>
                <button type="button" className="button" onClick={() => record(null)}>
                  Нет поддерживаемой карты
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setPending(null);
                    setMessage("Этот кадр пропущен.");
                  }}
                >
                  Пропустить замер
                </button>
              </div>
            </section>
          )}
        </div>
        <aside className="panel scanner-panel">
          <h2>Сессия</h2>
          <dl className="scanner-metrics" aria-live="polite">
            {stats(rows).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="buttons">
            <button
              type="button"
              className="button is-primary"
              disabled={!rows.length}
              onClick={() => downloadRows(rows)}
            >
              <Download size={18} aria-hidden />
              Скачать JSONL
            </button>
            <button
              type="button"
              className="button"
              disabled={!rows.length}
              onClick={() => {
                sessionRows.pop();
                setRows([...sessionRows]);
                setMessage("Последний замер удалён.");
              }}
            >
              Отменить последний
            </button>
          </div>
          <p className="scanner-small">
            В файле только разметка и задержки. Скачай его перед перезагрузкой страницы.
          </p>
        </aside>
      </div>
      <SearchDialog
        title="Фактическая карта"
        open={manual}
        onClose={() => setManual(false)}
        onPick={(actual) => {
          if (!supported.has(actual.language)) {
            setManual(false);
            setMessage("Для карты на другом языке выбери «Нет поддерживаемой карты».");
          } else record(identity(actual), actual.language);
        }}
      />
    </section>
  );
}
