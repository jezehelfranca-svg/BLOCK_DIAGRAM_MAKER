// The only DOM touchpoint of the export lane: hand text / bytes to the browser as a file download.
// The exporters themselves (csv / svg / pdf / dxf) are pure and never import this module.

/** @param {string} filename  @param {string | Uint8Array} data  @param {string} mime */
export function downloadBlob(filename, data, mime = 'application/octet-stream') {
  const blob = new Blob([data], { type: mime });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke late: revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(href), 4000);
}
