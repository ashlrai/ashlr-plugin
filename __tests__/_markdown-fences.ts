type Fence = {
  marker: string;
  language: string;
  line: number;
  body: string[];
};

export function scanFences(source: string): { closed: Fence[]; unclosed: Fence | null } {
  const closed: Fence[] = [];
  let fence: Fence | null = null;

  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!fence) {
      // A backtick fence's info string cannot contain backticks.
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
        fence = {
          marker: marker[1],
          language: marker[2].trim().split(/\s+/)[0].toLowerCase(),
          line: index + 1,
          body: [],
        };
      }
      continue;
    }

    const closesFence = marker
      && marker[1][0] === fence.marker[0]
      && marker[1].length >= fence.marker.length
      && !marker[2].trim();
    if (closesFence) {
      closed.push(fence);
      fence = null;
    } else {
      fence.body.push(line);
    }
  }

  return { closed, unclosed: fence };
}
