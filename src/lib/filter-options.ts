/**
 * The options a combobox lists. Until the user types, every option is listed, so a field that
 * already holds a value still shows the whole list. Once they type, only the options that contain
 * the text (ignoring case) are listed.
 */
export function filterOptions(options: readonly string[], text: string, typed: boolean): string[] {
  const needle = text.trim().toLowerCase();
  if (!typed || !needle) return [...options];
  return options.filter((o) => o.toLowerCase().includes(needle));
}

/** The index of the option that equals the text, or -1 when none does. */
export function highlightIndex(listed: readonly string[], text: string): number {
  return listed.indexOf(text);
}

/** The next highlighted index for an arrow key, wrapping at both ends. From nothing, down goes to the first and up to the last. */
export function stepIndex(current: number, count: number, direction: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return direction === 1 ? 0 : count - 1;
  return (current + direction + count) % count;
}

/** Where the typed text sits in an option, ignoring case, as [start, end); [-1, -1] when it doesn't. */
export function matchRange(option: string, text: string): [number, number] {
  const needle = text.trim().toLowerCase();
  const at = needle ? option.toLowerCase().indexOf(needle) : -1;
  return at < 0 ? [-1, -1] : [at, at + needle.length];
}
