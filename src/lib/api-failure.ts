// Database exceptions can contain query parameters, text or filenames. Keep
// the fixed route label at the call site and log only a known category here.
export function apiFailureKind(error: unknown): "database" | "timeout" | "validation" | "internal" {
  try {
    if (error instanceof Error) {
      switch (error.name) {
        case "NeonDbError":
        case "DatabaseError": return "database";
        case "AbortError":
        case "TimeoutError": return "timeout";
        case "ZodError": return "validation";
      }
    }
  } catch {
    // Unrecognised thrown objects can themselves have throwing accessors.
  }
  return "internal";
}
