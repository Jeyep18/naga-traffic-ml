/**
 * Returns true if the current browser can allocate a WebGL 2 context.
 * Three.js 0.187+ requires WebGL 2 and does not fall back to WebGL 1.
 */
export function isWebGL2Available(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): boolean {
  if (!doc) return false;
  try {
    const canvas = doc.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
    return true;
  } catch {
    return false;
  }
}
