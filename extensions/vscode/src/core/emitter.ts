export type Listener<T> = (value: T) => void;

/** A minimal typed event emitter, so the core layer needs nothing from VS Code. */
export class Emitter<T> {
  private readonly listeners = new Set<Listener<T>>();

  /** Subscribe; the returned function unsubscribes. */
  on(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(value: T): void {
    for (const listener of [...this.listeners]) {
      try { listener(value); } catch (error) { console.error('AgenVerse listener failed:', error); }
    }
  }

  get size(): number { return this.listeners.size; }
}
