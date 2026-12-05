"use client";

import { CardArt, dexNumber, statusLabels } from "@/lib/dex/client.jsx";
import "@/app/pocket-workspace.css";

const statuses = Object.entries(statusLabels).filter(([id]) => id !== "catalog_unavailable");

export function DexTile({ species, targets = [], onOpen, ref }) {
  const representative =
    targets.find((target) => target.preferred_print_id) ||
    targets.find((target) => target.collected) ||
    targets.find((target) => target.known_card);
  const number = dexNumber(species);
  return (
    <button ref={ref} type="button" className="card-desk-tile" onClick={onOpen}>
      <span className="card-desk-tile-art">
        <span aria-hidden="true">{number}</span>
        <CardArt target={representative} />
      </span>
      <strong>{species.name}</strong>
      <small>№ {number}</small>
      <small>
        {targets.length
          ? `${targets.filter((target) => target.collected).length} из ${targets.length} в коллекции`
          : "Цели выключены"}
      </small>
    </button>
  );
}

export function DexFilters({ query, setQuery, status, setStatus }) {
  return (
    <div className="card-desk-search">
      <input
        className="input"
        type="search"
        name="dex-search"
        placeholder="Имя или номер"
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
          <option value="">Все виды</option>
          {statuses.map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
