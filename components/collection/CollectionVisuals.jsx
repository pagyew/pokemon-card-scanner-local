"use client";

import { LayoutGrid, List, Search } from "lucide-react";
import { ArtImage, Button } from "@/components/ui";
import { langName } from "@/lib/client.mjs";
import "@/app/collection/collection.css";

export function CollectionTile({ card, count, printing, onOpen }) {
  return (
    <button className="collection-card" type="button" onClick={onOpen}>
      <span className="card-cover">
        <ArtImage card={card} />
        <span className="copy-badge" aria-label={`Экземпляров: ${count}`}>
          ×{count}
        </span>
      </span>
      <span className="card-description">
        <strong lang={card.language || undefined}>{card.name}</strong>
        <span className="card-number">
          {printing
            ? [langName(card.language), card.number].filter(Boolean).join(" · ")
            : "Выпуск уточняется"}
        </span>
        {printing && card.set_name && <span className="artist">{card.set_name}</span>}
        {card.illustrator && <span className="artist">{card.illustrator}</span>}
      </span>
    </button>
  );
}

export function CollectionFilters({ view, setView, query, setQuery, split, setSplit, disabled }) {
  return (
    <div className="collection-toolbar">
      <div className="display-options" role="group" aria-label="Вид коллекции">
        {[
          ["grid", LayoutGrid, "Галерея"],
          ["list", List, "Список"],
        ].map(([mode, Icon, name]) => (
          <Button
            key={mode}
            variant="quiet"
            onClick={() => setView(mode)}
            className={view === mode ? "chosen" : undefined}
            aria-pressed={view === mode}
          >
            <Icon aria-hidden="true" size={16} />
            {name}
          </Button>
        ))}
      </div>
      <div className="collection-filters">
        <label className="search-field">
          <Search aria-hidden="true" size={16} />
          <input
            aria-label="Поиск по коллекции"
            className="input"
            name="collection-search"
            type="search"
            placeholder="Имя, номер или художник"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={split}
            disabled={disabled}
            onChange={(event) => setSplit(event.target.checked)}
          />
          По языкам
        </label>
      </div>
    </div>
  );
}
