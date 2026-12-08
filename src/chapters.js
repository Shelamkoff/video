/**
 * Chapters cover [start, next start), with an optional earlier exclusive end.
 * The initial gap and gaps between explicit ends and next starts return null.
 */
export function createVideoChapters(input = []) {
  if (!Array.isArray(input)) throw new TypeError('Chapters must be an array');
  const chapters = Array.from(input, entry => {
    if (!entry || !Number.isFinite(entry.start) || entry.start < 0 ||
        typeof entry.title !== 'string' || !entry.title.trim()) {
      throw new TypeError('Chapter requires a nonnegative finite start and a nonempty title');
    }
    const { start, title, end } = entry;
    if (end !== undefined && (!Number.isFinite(end) || end <= start)) {
      throw new RangeError('Chapter end must be finite and greater than start');
    }
    return { start, title, end };
  }).sort((a,b) => a.start-b.start);
  const items = Object.freeze(chapters.map((chapter,index) => {
    const next = chapters[index+1]?.start ?? Infinity;
    if (next <= chapter.start || (chapter.end !== undefined && chapter.end > next)) {
      throw new RangeError('Chapter intervals must not overlap or share a start');
    }
    return Object.freeze({start:chapter.start,end:chapter.end ?? next,title:chapter.title});
  }));
  function at(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    let low = 0, high = items.length;
    while (low < high) {
      const mid = low + Math.floor((high-low)/2);
      if (items[mid].start <= seconds) low = mid+1;
      else high = mid;
    }
    const chapter = items[low-1];
    return chapter && seconds < chapter.end ? chapter : null;
  }
  return Object.freeze({items,at});
}
