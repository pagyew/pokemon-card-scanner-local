import { DatabaseSync } from "node:sqlite";
import { catalogCard, hasNativeScript } from "../server/catalog.mjs";
import { join } from "node:path";

export const catalogLanguages = new Set(["en", "ja", "zh-Hans"]);
const searchable = [
  "printing_id",
  "name",
  "english_name",
  "number",
  "number_short",
  "set_name",
  "set_english_name",
  "set_code",
  "illustrator",
];

function fold(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replaceAll("ς", "σ")
    .trim();
}

function numberKey(value) {
  return fold(value)
    .replace(/\s/gu, "")
    .replace(/(^|\/)0+(?=[0-9])/g, "$1");
}

function printedKey(value) {
  return fold(value).replace(/\s+/gu, " ");
}

function picture(value) {
  const id = value?.picture?.front?.image;
  return typeof id === "string" && /^[a-f0-9]{32}$/.test(id) ? id : null;
}

function imageUrl(id, variantId) {
  return (
    "/api/catalog/image?" +
    new URLSearchParams({
      printing_id: id,
      ...(variantId === undefined ? {} : { variant_id: variantId }),
    })
  );
}

function record(set, card, printingId) {
  const imageId = picture(card);
  const variants = (card.variants ?? []).map((variant) => {
    const variantImage = picture(variant);
    return {
      id: variant.id,
      name: variant.name || variant.id,
      finish: variant.finish ?? null,
      role: variant.role ?? null,
      image_id: variantImage,
      image_url: variantImage ? imageUrl(printingId, variant.id) : null,
    };
  });
  const species = card.species ?? [];
  const original = typeof card.originalName === "string" && card.originalName.trim();
  return catalogCard({
    printing_id: printingId,
    painting_id: card.painting?.id ?? null,
    name: card.name || card.englishName || String(card.id),
    english_name: card.englishName ?? null,
    set_id: set.id,
    set_name: set.name || set.id,
    set_code: set.printedCode || set.code || null,
    set_english_name: set.englishName ?? null,
    number: String(card.number?.printed || card.number?.short || card.id),
    number_short: String(card.number?.short || card.id),
    language: card.language || set.language,
    illustrator: card.credit || (card.artists ?? []).map((artist) => artist.name).join(", "),
    rarity: card.rarity ?? null,
    card_type: card.cardType ?? null,
    species_ids: species.map((entry) => entry.id).filter(Number.isInteger),
    species_forms: species.flatMap((entry) => (entry.forms ?? []).map((form) => form.id)),
    source_character_ids: (card.characters ?? []).map((entry) => entry.id),
    image_id: imageId,
    image_url: imageId ? imageUrl(printingId) : null,
    default_variant_id: card.defaultVariant ?? null,
    variants,
    ...(original ? { original_name: original } : {}),
  });
}

const catalogSchema = `
  CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE cards (
    printing_id TEXT PRIMARY KEY, language TEXT NOT NULL, set_id TEXT NOT NULL,
    painting_id TEXT, number TEXT NOT NULL, number_short TEXT NOT NULL,
    search_text TEXT NOT NULL, record TEXT NOT NULL
  );
  CREATE INDEX cards_language_set ON cards(language, set_id, number_short);
  CREATE INDEX cards_set ON cards(set_id, number_short);
  CREATE INDEX cards_number ON cards(number_short, number);
  CREATE INDEX cards_painting ON cards(painting_id);
`;
const printedSchema = `
  CREATE TABLE source(revision TEXT NOT NULL);
  CREATE TABLE art(
    printing_id TEXT PRIMARY KEY, painting_id TEXT NOT NULL, language TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE text(
    printing_id TEXT PRIMARY KEY, title TEXT NOT NULL, moves TEXT NOT NULL, hp INTEGER
  ) WITHOUT ROWID;
  PRAGMA user_version=2;
`;

function movesFor(text) {
  return [
    ...new Set(
      [...(text.attacks ?? []), ...(text.abilities ?? [])]
        .map((move) => printedKey(move.name))
        .filter(Boolean),
    ),
  ].sort();
}

export async function buildCatalogTables(directory, revision, files) {
  const catalog = new DatabaseSync(join(directory, "catalog.sqlite3"));
  const print = new DatabaseSync(join(directory, "printed-text.sqlite3"));
  try {
    catalog.exec(catalogSchema + "BEGIN");
    print.exec(printedSchema + "BEGIN");
    const addCard = catalog.prepare("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const addArt = print.prepare("INSERT INTO art VALUES (?, ?, ?)");
    const addText = print.prepare("INSERT INTO text VALUES (?, ?, ?, ?)");
    const dexCards = [];
    const setReleaseDates = {};
    let artCount = 0;
    let textCount = 0;
    let corpusSpecies;
    const printedTitles = new Map();
    const untranslated = [];
    let license;
    let notice;
    for await (const [name, bytes] of files) {
      if (name === "LICENSE") {
        license = bytes;
        continue;
      }
      if (name === "NOTICE") {
        notice = bytes;
        continue;
      }
      const source = JSON.parse(bytes.toString("utf8"));
      if (name === "v1/pokemon.json") {
        corpusSpecies = source.species;
        continue;
      }
      const [, section, languageFolder, file] = name.split("/");
      const setId = `${languageFolder}/${file.slice(0, -5)}`;
      if (section === "sets" && source.id !== setId)
        throw new Error(`CardCorpus set ID mismatch: ${name}`);
      if (section === "sets" && catalogLanguages.has(source.language) && source.released?.date)
        setReleaseDates[setId] = source.released.date;
      for (const card of source.cards) {
        const printingId = `${setId}/${card.id}`;
        if (section === "text") {
          if (!card.text) continue;
          const { name: title, hp } = card.text;
          if (hasNativeScript(title)) printedTitles.set(printingId, title.trim());
          addText.run(
            printingId,
            printedKey(title),
            JSON.stringify(movesFor(card.text)),
            Number.isInteger(hp) && hp > 0 ? hp : null,
          );
          textCount++;
          continue;
        }
        const language = card.language || source.language;
        if (card.painting?.id) {
          addArt.run(printingId, card.painting.id, language);
          artCount++;
        }
        if (!catalogLanguages.has(language)) continue;
        const row = record(source, card, printingId);
        if (["ja", "zh-Hans"].includes(row.language) && !hasNativeScript(row.name))
          untranslated.push(printingId);
        const searchText = searchable.map((key) => fold(row[key])).join(" ");
        addCard.run(
          printingId,
          language,
          setId,
          row.painting_id,
          numberKey(row.number),
          numberKey(row.number_short),
          searchText,
          JSON.stringify(row),
        );
        dexCards.push({
          printing_id: printingId,
          name: row.name,
          english_name: row.english_name,
          card_type: row.card_type,
          species_ids: row.species_ids,
          species_forms: row.species_forms,
        });
      }
    }
    if (
      !dexCards.length ||
      !artCount ||
      !textCount ||
      !corpusSpecies?.length ||
      !license ||
      !notice
    )
      throw new Error("Missing required cards, text, forms or license in CardCorpus source");
    const addInfo = catalog.prepare("INSERT INTO metadata VALUES (?, ?)");
    addInfo.run("revision", revision);
    addInfo.run("count", String(dexCards.length));
    print.prepare("INSERT INTO source VALUES (?)").run(revision);
    print.exec("CREATE INDEX sibling_art ON art(painting_id); COMMIT");
    catalog.exec("COMMIT");
    const supplementalNames = Object.fromEntries(
      untranslated
        .sort()
        .filter((id) => printedTitles.has(id))
        .map((id) => [id, printedTitles.get(id)]),
    );
    return {
      dexCards,
      corpusSpecies,
      license,
      notice,
      artCount,
      textCount,
      supplementalNames,
      setReleaseDates: Object.fromEntries(Object.entries(setReleaseDates).sort()),
    };
  } finally {
    catalog.close();
    print.close();
  }
}
