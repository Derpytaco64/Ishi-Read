// CLAUDE-ADDED: Same thresholds and one-decimal formatting as the Android app's own
// SettingsDrawerContent.formatFileSize, so the two clients describe the same download with the same
// number. Decimal units (MB = 1000 kB), matching what iOS/macOS report for storage.
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${ (bytes / 1_000_000_000).toFixed(1) } GB`;
  if (bytes >= 1_000_000) return `${ (bytes / 1_000_000).toFixed(1) } MB`;
  if (bytes >= 1_000) return `${ (bytes / 1_000).toFixed(1) } KB`;
  return `${ bytes } B`;
}
