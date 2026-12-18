/**
 * Fetch a static data file, transparently un-gzipping `.gz` files in the browser.
 *
 * Text data is stored pre-gzipped so it's small on any static host (GitHub Pages does not
 * compress every content type). Some servers send `.gz` files with `Content-Encoding: gzip`, in
 * which case the browser has already decompressed them — so check the gzip magic bytes rather
 * than trusting the file name.
 */
export async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export async function fetchText(url: string): Promise<string> {
  return new TextDecoder().decode(await fetchBytes(url));
}

export async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T;
}
