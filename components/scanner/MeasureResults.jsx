import { latencySummary, summarizeMeasurements } from "@/lib/measure-metrics.mjs";
import "./scanner.css";

const knownLanguages = ["en", "ja", "zh-Hans"];
const format = new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 });
const portion = (n, d) => (d ? `${n} из ${d} · ${format.format(n / d)}` : "—");

function stats(rows) {
  const dimensions = rows.map((row) => ({
    ...row,
    language: row.subsets?.find((value) => knownLanguages.includes(value)),
  }));
  const {
    exact,
    art,
    negative,
    statuses,
    without_automatic_match: missed,
  } = summarizeMeasurements(dimensions);
  const timing = latencySummary(
    rows
      .filter(({ observed }) => observed.warm && observed.status !== "error")
      .map(({ observed }) => observed.latency_ms),
  );
  return [
    ["Точность проверяемых ответов о выпуске", portion(exact.correct, exact.correct + exact.wrong)],
    [
      "Верные выпуски среди размеченных выпусков",
      portion(exact.correct, exact.known_printing_cases),
    ],
    ["Верные выпуски на всех размеченных кадрах", portion(exact.correct, rows.length)],
    ["Только верная иллюстрация", portion(art.correct, art.correct + art.wrong)],
    ["Карты без автоматического совпадения", portion(missed.cases, missed.known_card_cases)],
    [
      "Ложные совпадения на кадрах без поддерживаемой карты",
      portion(negative.exact + negative.art, negative.cases),
    ],
    ...(exact.unverified
      ? [["Точные ответы без достаточной разметки", String(exact.unverified)]]
      : []),
    ...(statuses.error ? [["Ошибки запроса", String(statuses.error)]] : []),
    ...(timing.median === null
      ? []
      : [
          ["Медиана после прогрева", `${Math.round(timing.median)} мс`],
          ["95-й процентиль после прогрева", `${Math.round(timing.p95_nearest_rank)} мс`],
        ]),
  ];
}

export function MeasureResults({ rows, heading: Heading = "h2", children }) {
  return (
    <aside className="panel scanner-panel">
      <Heading>Сессия</Heading>
      <p className="scanner-small">
        Выпуск сравнивается по ID каталога. Повторные кадры учитываются отдельно.
      </p>
      <dl className="scanner-metrics" aria-live="polite">
        {stats(rows).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </aside>
  );
}
