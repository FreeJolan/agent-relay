/**
 * Map an image reference inside an Antigravity artifact (`![alt](src)`) to a path relative to the
 * conversation's artifact folder, which is what `read_change` accepts. Antigravity writes absolute
 * paths (`/Users/…/.gemini/antigravity/brain/<conversationId>/shot.png`, sometimes as `file://`);
 * relative references resolve against the document's own folder. Returns undefined for anything
 * outside the folder (the daemon would refuse it anyway).
 */
export function artifactRelativePath(src: string, conversationId: string, docPath: string): string | undefined {
  let path = src.trim().replace(/^<|>$/g, '');
  if (/^https?:/i.test(path)) return undefined;
  path = path.replace(/^file:\/\//i, '');
  try {
    path = decodeURI(path);
  } catch {
    // Keep it as written.
  }
  if (path.startsWith('/')) {
    const marker = `/${conversationId}/`;
    const at = path.indexOf(marker);
    if (at < 0) return undefined;
    path = path.slice(at + marker.length);
  } else {
    const dir = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/') + 1) : '';
    path = dir + path.replace(/^\.\//, '');
  }
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : undefined;
}
