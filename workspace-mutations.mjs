// One controller instance, one configured workspace. Serialize code writes and
// shell synchronization; an independent external OS writer is outside this lock.
let tail = Promise.resolve();
export async function withWorkspaceMutation(operation, { signal } = {}) {
  if (typeof operation !== "function") throw new TypeError("A trusted workspace operation is required");
  if (signal?.aborted) throw new DOMException("Workspace operation cancelled before execution", "AbortError");
  const previous = tail;
  let unlock;
  const own = new Promise((resolve) => { unlock = resolve; });
  tail = previous.catch(() => {}).then(() => own);
  let abort;
  const aborted = signal ? new Promise((_, reject) => { abort = () => reject(new DOMException("Workspace operation cancelled before execution", "AbortError")); signal.addEventListener("abort", abort, { once: true }); }) : null;
  try {
    await (aborted ? Promise.race([previous.catch(() => {}), aborted]) : previous.catch(() => {}));
    if (signal?.aborted) throw new DOMException("Workspace operation cancelled before execution", "AbortError");
    return await operation();
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    unlock();
  }
}
