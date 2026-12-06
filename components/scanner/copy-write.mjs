const retryable = (error) =>
  error instanceof TypeError ||
  error instanceof SyntaxError ||
  error?.name === "TimeoutError" ||
  [408, 500, 502, 503, 504].includes(error?.status);
const delay = () => new Promise((resolve) => setTimeout(resolve, 300));

// A fresh write represents a new physical copy. A retry reuses that write's
// exact body, even if a newer frame recognizes the card differently.
export function createCopyWriter(send, changed, { wait = delay, active = () => true } = {}) {
  const unresolved = new Map();
  const inFlight = new Set();

  async function deliver(operation) {
    const { id, path, body } = operation;
    if (inFlight.has(id)) return;
    inFlight.add(id);
    try {
      let result;
      try {
        result = await send(path, body);
      } catch (error) {
        if (!retryable(error)) throw error;
        await wait();
        if (!active()) return;
        try {
          result = await send(path, body);
        } catch (retryError) {
          if (!retryable(retryError)) throw retryError;
          unresolved.set(id, operation);
          changed(unresolved.size);
          return;
        }
      }
      if (unresolved.delete(id)) changed(unresolved.size);
      if (active()) return operation.receive(result);
    } catch (error) {
      if (unresolved.delete(id)) changed(unresolved.size);
      throw error;
    } finally {
      inFlight.delete(id);
    }
  }

  return {
    write: (path, id, body, receive) =>
      deliver({ id, path, body: Object.freeze({ ...body }), receive }),
    retry() {
      const operation = unresolved.values().next().value;
      if (operation) return deliver(operation);
    },
    get waiting() {
      return unresolved.size > 0;
    },
    get busy() {
      return inFlight.size > 0;
    },
  };
}
