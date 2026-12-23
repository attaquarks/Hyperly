/**
 * Accumulates the per-segment final results of a streaming STT session into
 * ONE spoken utterance for display and dispatch.
 *
 * Deepgram-style streaming emits `is_final` after each short endpointing pause
 * (300 ms here), so a single sentence can produce several finals interleaved
 * with interims. Keeping them together until the turn-level quiet window
 * commits the whole sentence once — instead of a new transcript row and a new
 * Auto dispatch per fragment.
 *
 * Pure and dependency-free so the guards can drive it directly.
 */
export class StreamUtteranceAssembler {
  private finals: string[] = [];
  private interim = "";

  /** Add a finalized segment; it also closes the current interim. */
  addFinal(text: string): void {
    const trimmed = text.trim();
    if (trimmed) {
      this.finals.push(trimmed);
      this.interim = "";
    }
  }

  /**
   * Replace the current interim segment. Returns false when the text is
   * unchanged, so repeated identical interims during silence do not postpone
   * the quiet-window timer.
   */
  setInterim(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed === this.interim) return false;
    this.interim = trimmed;
    return true;
  }

  hasFinals(): boolean {
    return this.finals.length > 0;
  }

  hasInterim(): boolean {
    return this.interim.length > 0;
  }

  /** Whole utterance so far (finals in order, then the current interim). */
  display(): string {
    return [...this.finals, this.interim]
      .map((part) => part.trim())
      .filter(Boolean)
      .join(" ");
  }

  /** The assembled utterance, cleared atomically. Empty when nothing pending. */
  take(): string {
    const text = this.display();
    this.finals = [];
    this.interim = "";
    return text;
  }

  clear(): void {
    this.finals = [];
    this.interim = "";
  }
}
