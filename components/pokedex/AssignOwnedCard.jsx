"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { Button, Dialog } from "@/components/ui";
import { CardThumb, CardDescription } from "@/components/CardPicker";
import { dexApi } from "@/lib/dex/client";

function Assignment({ onSaved }) {
  const params = useSearchParams();
  const copy = params.get("copy");
  const router = useRouter();
  const path = usePathname();
  const [result, setResult] = useState(null);
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!copy) return;
    const controller = new AbortController();
    setResult(null);
    setError("");
    setChosen("");
    dexApi("/api/pokedex/from-copy?" + new URLSearchParams({ copy }), undefined, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setResult(response);
        setChosen(response.targets.length === 1 ? response.targets[0].id : "");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [copy]);
  if (!copy) return null;
  function close() {
    const query = new URLSearchParams(params.toString());
    query.delete("copy");
    router.replace(path + (query.size ? "?" + query : ""), { scroll: false });
  }
  async function assign() {
    setSaving(true);
    setError("");
    try {
      await dexApi("/api/pokedex/illustration", {
        target: chosen,
        printing_id: result.card.printing_id,
      });
      onSaved(result.card.name);
      close();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog title="Иллюстрация для покедекса" onClose={close}>
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p role="status">Открываем карту…</p>}
      {result && (
        <>
          <div className="dex-preferred-print">
            <CardThumb card={result.card} large />
            <CardDescription card={result.card} />
          </div>
          {result.targets.length > 1 ? (
            <label className="field">
              <span className="label">Вид или форма</span>
              <span className="select">
                <select
                  name="dex-illustration-target"
                  value={chosen}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  <option value="">Выбери форму</option>
                  {result.targets.map((target) => (
                    <option key={target.id} value={target.id}>
                      {[target.name, target.form].filter(Boolean).join(" · ")}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          ) : (
            <p>
              {result.targets.length
                ? "Место в покедексе · " +
                  [result.targets[0].name, result.targets[0].form].filter(Boolean).join(" · ")
                : "Для этой карты сейчас нет места в покедексе. Проверь выбранные виды и формы."}
            </p>
          )}
        </>
      )}
      <div className="buttons">
        {!!result?.targets.length && (
          <Button variant="primary" loading={saving} disabled={!chosen} onClick={assign}>
            Показывать в покедексе
          </Button>
        )}
        <Button onClick={close}>Закрыть</Button>
      </div>
    </Dialog>
  );
}
export function AssignOwnedCard(props) {
  return (
    <Suspense fallback={null}>
      <Assignment {...props} />
    </Suspense>
  );
}
