import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { captureEntryLabels } from "../lib/capture-entry.mjs";
import { parseArgs } from "node:util";

const labels = {
  wrong_exact: "Исправлен точный выпуск",
  art_resolved: "Выбран выпуск для верного рисунка",
  art_corrected: "При выборе выпуска исправлен рисунок",
  manual_choice: "Выпуск указан вручную",
  manual_art: "Иллюстрация указана вручную",
  unsupported_identification: "Владелец отметил неподдерживаемую карту",
  busy: "Сканер занят (429)",
  cancelled: "Запрос отменён",
  error: "Ошибка сканирования",
  unknown: "Не определено",
  ambiguous: "Нужен выбор",
  manual_skip: "Пропущено вручную",
  manual_unsupported: "Отмечена неподдерживаемая карта",
  manual_error: "Ошибка ручного действия",
};
const options = {
  "data-dir": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};
try {
  const { values } = parseArgs({ options });
  if (values.help) console.log("npm run scans:review -- [--data-dir DIR] [--json]");
  else {
    const { reviewScans } = await import("../lib/server/scan-review.mjs");
    const dataDir = resolve(
      values["data-dir"] || process.env.POKELOCAL_DATA || join(homedir(), ".local/share/pokelocal"),
    );
    const report = reviewScans(dataDir);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else if (report.source === "missing") console.log("Журнал сканирований ещё не создан.");
    else if (report.source === "legacy") console.log("В старом журнале нет данных для разбора.");
    else if (!report.completed_sessions) console.log("Завершённых сеансов пока нет.");
    else {
      console.log(
        `Завершённых сеансов ${report.completed_sessions}. Запросов сканера ${report.scans}.`,
      );
      if (report.capture) {
        const { sessions, attempts, manual, discarded, submitted } = report.capture;
        console.log(
          `Захват в стопках со счётчиками (${sessions}). Начато серий ${attempts}, из них вручную ${manual}. Без подходящего кадра ${discarded}. Отправлено кадров ${submitted}.`,
        );
      }
      for (const [entry, count] of Object.entries(report.capture_entries || {}))
        console.log(`${captureEntryLabels[entry]} · ${count}`);
      for (const [device, groups] of Object.entries(report.printing_feedback)) {
        const client = device === "phone" ? "Телефон" : "Компьютер";
        for (const [group, totals] of Object.entries(groups)) {
          const label = group === "exact" ? "точный ответ сканера" : "первый предложенный выпуск";
          console.log(
            `${client} · ${label}. Совпал с выбором ${totals.first}, выбран другой ${totals.other}, карта не поддерживается ${totals.unsupported}, без оценки выпуска ${totals.unverified}.`,
          );
        }
      }
      for (const item of report.reviewed) {
        const previous = item.printing_id ?? item.painting_id ?? "без результата";
        const selected =
          item.choice.printing_id ?? item.choice.painting_id ?? "нет поддерживаемой карты";
        console.log(
          `${labels[item.category]} · кадр ${item.scan_event_id} · ${previous} → ${selected}`,
        );
      }
      for (const group of report.groups)
        console.log(
          `${labels[group.category]}${group.reason ? " · " + group.reason : ""} · ${group.count}`,
        );
      if (
        !report.reviewed.length &&
        !report.groups.length &&
        !Object.keys(report.printing_feedback).length
      )
        console.log("Записей для разбора пока нет.");
    }
  }
} catch (cause) {
  console.error(
    cause.code?.startsWith("ERR_PARSE_ARGS")
      ? "Неизвестный или неполный аргумент. Используй --help."
      : "Не удалось открыть журнал или прочитать локальные метаданные.",
  );
  process.exitCode = 1;
}
