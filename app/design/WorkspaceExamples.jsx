"use client";
import { useMemo, useState } from "react";
import BinderPage from "@/components/binder/Binder";
import { DexRules } from "@/components/pokedex/DexRules";
import { generateLayout } from "@/lib/dex/layout.mjs";
import { categories, profiles } from "@/lib/dex/profiles.mjs";

const sampleSpecies = [
  [50, "Diglett"],
  [51, "Dugtrio"],
  [133, "Eevee"],
  [144, "Articuno"],
  [245, "Suicune"],
  [470, "Leafeon"],
  [960, "Wiglett"],
  [961, "Wugtrio"],
  [1009, "Walking Wake"],
];
const speciesById = new Map(
  sampleSpecies.map(([id, name]) => [id, { species_id: id, dex_number: id, name, forms: [] }]),
);
export function RulesExample() {
  const [settings, setSettings] = useState({
    form_mode: "species",
    form_categories: profiles[0].form_categories,
    known_cards_only: true,
    display_order: "family",
    thematic_groups: [
      { id: "diglett", name: "Diglett и Wiglett", species_ids: [50, 51, 960, 961] },
    ],
  });
  function save(update) {
    setSettings((current) => {
      const copy = structuredClone(current);
      update(copy);
      return copy;
    });
    return true;
  }
  return (
    <DexRules
      dex={{
        settings,
        form_profiles: profiles,
        form_categories: categories,
        thematic_groups: settings.thematic_groups,
      }}
      byId={speciesById}
      save={save}
    />
  );
}

export function AlbumExample({ cards }) {
  const source = useMemo(() => {
    const album = {
      id: "example",
      name: "Карманный альбом",
      sheet_count: 2,
      sides: 2,
      rows: 3,
      cols: 3,
    };
    const targets = cards.map((c) => ({
      id: `species:${c.dex_number}`,
      name: c.speciesName,
      dex_number: c.dex_number,
      species_id: c.dex_number,
      printing_id: c.printing_id,
      collected: true,
    }));
    const load = async () => ({ albums: [album], mode: "family", layout: null });
    const preview = async ({ albums, mode }) => ({
      layout: generateLayout(targets, albums, mode),
      preview_key: "example",
    });
    return { load, preview, save: preview };
  }, [cards]);
  return <BinderPage source={source} embedded />;
}
