"use client";

import { Check, Star } from "lucide-react";
import { CardArt, dexNumber, statusLabels } from "@/lib/dex/client.jsx";
import "@/app/pocket-workspace.css";

const statuses = ["collected", "wanted", "uncollected"];

const regionNames = {
  alola: "Алола",
  galar: "Галар",
  "galar-standard": "Галар",
  "galar-zen": "Галар · Zen Mode",
  hisui: "Хисуи",
  paldea: "Палдея",
  "paldea-combat-breed": "Палдея · Combat Breed",
  "paldea-blaze-breed": "Палдея · Blaze Breed",
  "paldea-aqua-breed": "Палдея · Aqua Breed",
};

export function dexFormName(target) {
  const name = target.form_name || target.form;
  if (!name || name === target.name) return "";
  if (regionNames[target.form_id]) return regionNames[target.form_id];
  return target.form_category === "base" && name === "Standard" ? "Обычная форма" : name;
}

export const dexTargetName = (target) =>
  [target.name, dexFormName(target)].filter(Boolean).join(" · ");

export function DexTile({ target, onOpen, ref }) {
  const form = dexFormName(target);
  const status = statusLabels[target.status] || (target.collected ? statusLabels.collected : "");
  return (
    <button ref={ref} type="button" className="card-desk-tile" onClick={onOpen}>
      <span className="card-desk-tile-art">
        <CardArt target={target} exactForm />
      </span>
      <span className="card-desk-tile-label">
        <small className="card-desk-tile-number">№ {dexNumber(target)}</small>
        <strong>{target.name}</strong>
        {form && <small className="card-desk-tile-form">{form}</small>}
      </span>
      {(status || target.favorite) && (
        <small className="card-desk-tile-status">
          {target.collected && <Check size={16} aria-hidden />}
          {status}
          {target.favorite && (
            <>
              <Star size={15} aria-hidden />
              <span className="is-sr-only">Избранное</span>
            </>
          )}
        </small>
      )}
    </button>
  );
}

export function DexFilters({ query, setQuery, status, setStatus, inputRef }) {
  return (
    <div className="card-desk-search">
      <input
        ref={inputRef}
        className="input"
        type="search"
        name="dex-search"
        placeholder="Имя, форма или номер"
        aria-label="Найти покемона"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="select">
        <select
          aria-label="Статус коллекции"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">Все виды и формы</option>
          {statuses.map((id) => (
            <option value={id} key={id}>
              {statusLabels[id]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
