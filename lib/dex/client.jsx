"use client";

import { useState } from "react";
import formIcons from "./sprite-forms.json";
import "./sprites.css";
import { Dialog } from "@/components/ui";
import { api, langName } from "../client.mjs";

export const numberFormat = new Intl.NumberFormat("ru-RU");
export const dexNumber = (value) => String(value.dex_number ?? value.species_id).padStart(4, "0");
export const statusLabels = {
  collected: "В коллекции",
  wanted: "Ищу",
  uncollected: "Нет в коллекции",
  unconfirmed: "Карта не подтверждена",
  catalog_unavailable: "Каталог карт недоступен",
};
export const printingLabel = (card) =>
  [card.name, card.set_name, card.number, langName(card.language), card.finish || card.variant]
    .filter((value) => typeof value === "string" && value)
    .join(" · ");
export const targetPrinting = (target) => target?.preferred_print_id || null;

function SpeciesSprite({ target, className, exactForm }) {
  const species = Number(target?.species_id ?? target?.dex_number);
  if (!Number.isInteger(species) || species < 1 || species > 1025) return null;
  const formIcon = formIcons[species + ":" + target.form_id];
  const missingForm =
    exactForm && target.form_id && target.form_category !== "base" && formIcon == null;
  const index = missingForm ? 0 : (formIcon ?? species);
  return (
    <span
      aria-hidden="true"
      className={["species-sprite", className].filter(Boolean).join(" ")}
      style={{
        backgroundPosition:
          ((index % 12) * 100) / 11 + "% " + (Math.floor(index / 12) * 100) / 136 + "%",
      }}
    />
  );
}

export const dexApi = (path, body, signal) => api(path, body, { signal });

export function CardArt({ target, className, eager = false, exactForm = false }) {
  const id = targetPrinting(target);
  const [unavailable, setUnavailable] = useState(null);
  if (!id || id === unavailable)
    return <SpeciesSprite target={target} className={className} exactForm={exactForm} />;
  return (
    <img
      className={className}
      alt=""
      loading={eager ? "eager" : "lazy"}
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
