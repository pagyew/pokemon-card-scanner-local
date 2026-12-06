"use client";
import { languages } from "../CardPicker.jsx";
import "./scanner.css";
export function ScanSettings({
  view,
  changeDevice,
  changeLanguage,
  changeDuplicates,
  changeFlip,
  changeFraming,
  idPrefix = "scanner",
}) {
  return (
    <div className="scanner-settings" id={`${idPrefix}-settings`} hidden={!view.settings}>
      {view.devices.length > 0 && (
        <div className="field">
          <label className="label" htmlFor={`${idPrefix}-device`}>
            Камера
          </label>
          <span className="select is-fullwidth">
            <select
              id={`${idPrefix}-device`}
              value={view.device}
              disabled={view.phase === "opening"}
              onChange={(event) => changeDevice(event.target.value)}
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
        <label className="label" htmlFor={`${idPrefix}-framing`}>
          Кадр камеры
        </label>
        <span className="select is-fullwidth">
          <select
            id={`${idPrefix}-framing`}
            value={view.framing || "auto"}
            disabled={view.recognizing}
            onChange={(event) => changeFraming(event.target.value)}
          >
            <option value="auto">Автоматически</option>
            <option value="contain">Весь кадр</option>
            <option value="cover">Заполнить экран</option>
          </select>
        </span>
      </div>
      {view.phase === "live" && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={Boolean(view.flipX)}
            disabled={view.recognizing}
            onChange={(event) => changeFlip(event.target.checked)}
          />{" "}
          Исправить зеркальный сигнал камеры
        </label>
      )}
      <div className="field">
        <label className="label" htmlFor={`${idPrefix}-language`}>
          Язык сканирования
        </label>
        <span className="select is-fullwidth">
          <select
            id={`${idPrefix}-language`}
            value={view.language}
            onChange={(event) => changeLanguage(event.target.value)}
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
        <label className="label" htmlFor={`${idPrefix}-duplicates`}>
          Повторные карты
        </label>
        <span className="select is-fullwidth">
          <select
            id={`${idPrefix}-duplicates`}
            value={view.duplicatePolicy}
            disabled={view.policySaving}
            onChange={(event) => changeDuplicates(event.target.value)}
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
