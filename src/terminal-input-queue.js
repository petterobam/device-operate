// Terminal keystrokes arrive in very small chunks. Batch them briefly to avoid
// one HTTP request per key, but keep writes serialized: fetch requests can
// complete out of order, which makes a typed command arrive scrambled.
export function createTerminalInputQueue({
  send,
  delay = 8,
  schedule = globalThis.setTimeout,
  cancel = globalThis.clearTimeout,
  onError = () => {}
}) {
  if (typeof send !== "function") throw new TypeError("send must be a function");

  let buffer = "";
  let timer = null;
  let tail = Promise.resolve();
  let closed = false;

  function cancelTimer() {
    if (timer === null) return;
    cancel(timer);
    timer = null;
  }

  function flush() {
    cancelTimer();
    if (!buffer) return tail;
    const data = buffer;
    buffer = "";
    const request = tail.then(() => send(data));
    tail = request.catch((error) => onError(error));
    return tail;
  }

  function enqueue(data) {
    if (closed || !data) return;
    buffer += String(data);
    if (timer !== null) return;
    timer = schedule(() => {
      timer = null;
      flush();
    }, delay);
  }

  function close() {
    const pending = flush();
    closed = true;
    return pending;
  }

  return { enqueue, flush, close };
}
