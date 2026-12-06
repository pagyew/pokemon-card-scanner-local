"use client";

import { LayoutGrid, List, Search } from "lucide-react";
import Link from "next/link";
import { ArtImage, Button, Dialog } from "@/components/ui";
import { CardDescription, CardThumb } from "@/components/CardPicker.jsx";
import { langName } from "@/lib/client.mjs";
import "@/app/collection/collection.css";

export function CollectionTile({ card, count, printing, multiplePrintings, onOpen }) {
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
          {multiplePrintings
            ? "Разные выпуски"
            : printing
              ? [langName(card.language), card.number].filter(Boolean).join(" · ")
              : "Выпуск уточняется"}
        </span>
        {!multiplePrintings && printing && card.set_name && (
          <span className="artist">{card.set_name}</span>
        )}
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
        <label className="checkbox collection-language-split">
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

export function CollectionCopy({ copy, onRefine, onDelete, dexHref, disabled, refined }) {
  const { card } = copy;
  return (
    <li className="copy-row">
      <div className="collection-copy-preview">
        <CardThumb card={card} reference={!copy.printing_id} />
        <CardDescription card={card} artworkOnly={!copy.printing_id} />
      </div>
      {!copy.printing_id && <p>Выпуск уточняется</p>}
      {copy.address && <p>{copy.address}</p>}
      {refined && <p role="status">Выпуск исправлен.</p>}
      <div className="button-row">
        <Button data-refine-copy={copy.id} disabled={disabled} onClick={onRefine}>
          Уточнить выпуск
        </Button>
        {dexHref && (
          <Link className="button" href={dexHref}>
            Выбрать для покедекса
          </Link>
        )}
        <Button variant="danger" disabled={disabled} onClick={onDelete}>
          Удалить из коллекции
        </Button>
      </div>
    </li>
  );
}

export function CopyRemoval({ copy, onClose, onDelete, busy, error }) {
  return (
    <Dialog
      title="Удалить экземпляр?"
      description="Этот экземпляр исчезнет из коллекции."
      initialFocus=".copy-removal-cancel"
      onClose={onClose}
    >
      <div className="collection-copy-preview">
        <CardThumb card={copy.card} reference={!copy.printing_id} />
        <CardDescription card={copy.card} artworkOnly={!copy.printing_id} />
      </div>
      {copy.address && <p>{copy.address}</p>}
      <p role="alert" className={error ? "issue" : "is-sr-only"}>
        {error}
      </p>
      <div className="button-row dialog-actions">
        <Button className="copy-removal-cancel" onClick={onClose}>
          Отмена
        </Button>
        <Button variant="danger" loading={busy} onClick={onDelete}>
          Удалить экземпляр
        </Button>
      </div>
    </Dialog>
  );
}
