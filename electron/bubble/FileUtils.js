import fs from 'node:fs';

export function safeWriteFileSync(filePath, data) {
  try { fs.writeFileSync(filePath, data); } catch {}
}

export function safeDeleteFileSync(filePath) {
  try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
}
