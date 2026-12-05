import "./scanner.css";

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

export function MeasureResults({ rows, heading: Heading = "h2", children }) {
  return (
    <aside className="panel scanner-panel">
      <Heading>Сессия</Heading>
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
