// Observe failures without resolving a native promise's value a second time.
// The intrinsic also accepts promises from other windows or with a custom then.
export function observeListener(result, onRejected = () => {}) {
  if (result === null || (typeof result !== 'object' && typeof result !== 'function')) return;
  try {
    Promise.prototype.then.call(result, () => {}, onRejected);
  } catch {
    // Let promise resolution read a custom thenable's method exactly once.
    void Promise.resolve(result).then(() => {}, onRejected);
  }
}
