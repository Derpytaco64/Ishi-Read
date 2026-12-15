// CLAUDE-ADDED: The single byte-size formatter for the whole app, server and client both -- which
// is why it lives in helpers/ rather than next-lib/ (server-only) or offline/ (where it started,
// back when only the download UI used it). It has no imports, so a Route Handler can use it as
// freely as a component can.
//
// Decimal units (MB = 1000 kB), one decimal place. Two reasons that base and not 1024:
//
//  - It matches the Android app's own SettingsDrawerContent.formatFileSize, so the two clients
//    describe the same download with the same number rather than leaving the user to work out why
//    their phone and their browser disagree about one file.
//  - It matches what iOS and macOS report for storage, which is the figure someone cross-checks
//    against when they go looking at how much space the app is using.
//
// This replaced a second, binary-unit formatter in api/books/route.ts (KiB/MiB/GiB on 1024, styled
// after calibre's book-detail panel). Having both meant the same file read as "572.2 MiB" in the
// book sheet's "File size:" chip and "600.0 MB" in the offline chip a few lines above it. Both were
// internally consistent and both were defensible in isolation; what wasn't defensible was showing
// them together. If this ever goes back to binary, it has to go back everywhere at once.
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${ (bytes / 1_000_000_000).toFixed(1) } GB`;
  if (bytes >= 1_000_000) return `${ (bytes / 1_000_000).toFixed(1) } MB`;
  if (bytes >= 1_000) return `${ (bytes / 1_000).toFixed(1) } KB`;
  return `${ bytes } B`;
}
