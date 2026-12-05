const REVOKE_OBJECT_URL_DELAY_MS = 60_000;

/**
 * Downloads a JSON value or Blob safely across desktop browsers, iOS Safari,
 * and Android WebView by deferring `URL.revokeObjectURL` for 60s so mobile
 * download managers do not get aborted mid-read.
 */
export function downloadBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }, REVOKE_OBJECT_URL_DELAY_MS);
  }
}

export function downloadJsonBlob(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  downloadBlobFile(blob, filename);
}
