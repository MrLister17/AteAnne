/**
 * What a live screen last rendered, so a background refresh can tell whether
 * its answer needs a re-render (D73). Most refreshes bring nothing new: a 304
 * hands back the very object already on screen, and a full answer whose JSON
 * matches what's shown needs nothing either.
 */
export class LastShown<T> {
  private value: T | null = null;
  private json: string | null = null;

  /** True when `next` must be rendered; either way it counts as shown from now on. */
  update(next: T): boolean {
    if (next === this.value) return false;
    const json = JSON.stringify(next);
    this.value = next;
    if (json === this.json) return false;
    this.json = json;
    return true;
  }

  /** Nothing is on screen any more (switching who you act for, leaving the screen). */
  forget(): void {
    this.value = null;
    this.json = null;
  }
}
