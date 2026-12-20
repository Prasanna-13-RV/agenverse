/** Runs `action` once, `wait` ms after the last call. */
export function debounce(action: () => void, wait: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; action(); }, wait);
  };
}
