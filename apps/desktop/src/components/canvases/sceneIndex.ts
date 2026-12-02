const chunkSize = 256;

// Copy only touched chunks so old scenes remain valid during undo and interrupted renders.
export class SceneMap<K, V> {
  private constructor(
    readonly positions: ReadonlyMap<K, number>,
    readonly chunks: readonly (readonly V[])[],
  ) {}
  static from<K, V>(entries: Iterable<readonly [K, V]>): SceneMap<K, V> {
    const positions = new Map<K, number>();
    const chunks: V[][] = [];
    for (const [key, value] of entries) {
      const i = positions.size;
      positions.set(key, i);
      (chunks[Math.floor(i / chunkSize)] ??= []).push(value);
    }
    return new SceneMap(positions, chunks);
  }
  at(index: number): V {
    return this.chunks[Math.floor(index / chunkSize)][index % chunkSize];
  }
  get(key: K): V | undefined {
    const i = this.positions.get(key);
    return i === undefined ? undefined : this.at(i);
  }
  has(key: K) {
    return this.positions.has(key);
  }
  with(changes: ReadonlyMap<K, V>): SceneMap<K, V> {
    if (!changes.size) return this;
    const chunks = this.chunks.slice();
    const copied = new Set<number>();
    for (const [key, value] of changes) {
      const i = this.positions.get(key);
      if (i === undefined) throw Error("Scene structure changed");
      const chunk = Math.floor(i / chunkSize);
      if (!copied.has(chunk)) {
        chunks[chunk] = chunks[chunk].slice();
        copied.add(chunk);
      }
      (chunks[chunk] as V[])[i % chunkSize] = value;
    }
    return new SceneMap(this.positions, chunks);
  }
}
