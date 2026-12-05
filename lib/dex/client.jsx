"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui";
import { api, langName } from "../client.mjs";

export const numberFormat = new Intl.NumberFormat("ru-RU");
export const dexNumber = (value) => String(value.dex_number ?? value.species_id).padStart(4, "0");
export const statusLabels = {
  collected: "В коллекции",
  wanted: "Ищу",
  uncollected: "Можно собрать",
  unconfirmed: "Карта не подтверждена",
  catalog_unavailable: "Каталог карт недоступен",
};
export const printingLabel = (card) =>
  [card.name, card.set_name, card.number, langName(card.language), card.finish || card.variant]
    .filter((value) => typeof value === "string" && value)
    .join(" · ");
export const targetPrinting = (target) =>
  target?.preferred_print_id ||
  target?.owned_prints?.[0]?.printing_id ||
  target?.owned_art?.[0]?.printing_id ||
  target?.printing_id ||
  target?.card_ids?.[0];

export const dexApi = (path, body, signal) => api(path, body, { signal });

export function CardArt({ target, className }) {
  const id = targetPrinting(target);
  const [unavailable, setUnavailable] = useState(null);
  if (!id || id === unavailable) return null;
  return (
    <img
      className={className}
      alt=""
      loading="lazy"
      decoding="async"
      src={"/api/catalog/image?printing_id=" + encodeURIComponent(id)}
      onError={() => setUnavailable(id)}
    />
  );
}

export function DeskDialog({ title, children, onClose }) {
  return (
    <Dialog wide title={title} onClose={onClose}>
      {children}
    </Dialog>
  );
}

export function SelectField({ title, value, onChange, children, disabled }) {
  return (
    <label className="field card-desk-field">
      <span className="label">{title}</span>
      <span className="select is-fullwidth">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        >
          {children}
        </select>
      </span>
    </label>
  );
}

export function CheckField({ title, checked, onChange, disabled }) {
  return (
    <label className="checkbox card-desk-check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
      />{" "}
      {title}
    </label>
  );
}
