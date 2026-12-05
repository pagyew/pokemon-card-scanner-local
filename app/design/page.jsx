import Guide from "./Guide";
import { Catalog } from "@/lib/server/catalog.mjs";
import { albumPrintings, comparisonPrintings } from "./examples.mjs";
import "./design.css";
export const metadata = { title: "Дизайн-система" };
export const dynamic = "force-dynamic";

function readExamples(directory) {
  if (!directory) return { cards: [] };
  const catalog = new Catalog(directory);
  try {
    const cards = [...albumPrintings, ...comparisonPrintings].flatMap(
      ([id, speciesName, dex_number]) => {
        const card = catalog.get(id);
        if (!card) return [];
        const { printing_id, painting_id, name, number, language, set_name, illustrator } = card;
        return [
          {
            printing_id,
            painting_id,
            name,
            number,
            language,
            set_name,
            illustrator,
            speciesName,
            dex_number,
          },
        ];
      },
    );
    return { cards };
  } catch (error) {
    if (error.code !== "ERR_SQLITE_ERROR") throw error;
    return {
      cards: [],
      loadError: "Локальный каталог не открылся. Повтори подготовку данных на компьютере.",
    };
  } finally {
    catalog.connection?.close();
  }
}

export default async function Design({ searchParams }) {
  const { section } = await searchParams;
  const examples = readExamples(process.env.POKELOCAL_DATA);
  return <Guide {...examples} section={section} />;
}
