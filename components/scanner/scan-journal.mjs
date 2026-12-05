// The server keeps only recognition metadata. Failure to open the journal must
// never prevent the collector from scanning or correcting a physical copy.
export function startJournal(api, mode, onError = () => {}) {
  const ready = api("/api/scan-sessions", { mode })
    .then(({ session }) => session.id)
    .catch(() => {
      onError();
      return null;
    });
  let closing;
  const deliveries = new Set();

  function deliver(task) {
    const delivery = ready.then((id) => (id ? task(id) : undefined)).catch(onError);
    deliveries.add(delivery);
    delivery.finally(() => deliveries.delete(delivery));
    return delivery;
  }

  return {
    async path(path, scanEventId) {
      const id = await ready;
      if (!id) return path;
      const params = new URLSearchParams({ scan_session: id });
      if (scanEventId) params.set("scan_event_id", String(scanEventId));
      return path + (path.includes("?") ? "&" : "?") + params;
    },
    event(kind, scanEventId, card) {
      return deliver((id) =>
        api(
          `/api/scan-sessions/${id}/events`,
          {
            kind,
            request_id: crypto.randomUUID(),
            ...(scanEventId ? { scan_event_id: scanEventId } : {}),
            ...(card?.printing_id ? { printing_id: card.printing_id } : {}),
            ...(card?.painting_id ? { painting_id: card.painting_id } : {}),
          },
          { keepalive: true },
        ),
      );
    },
    end(preview) {
      closing ??= Promise.allSettled([...deliveries]).then(() =>
        deliver((id) =>
          api(`/api/scan-sessions/${id}/end`, preview ? { preview: { ...preview } } : {}, {
            keepalive: true,
          }),
        ),
      );
      return closing;
    },
  };
}
