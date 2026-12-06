/** Structural failures of a modeling operation (the scene is left unchanged). */
export type ArchErrorCode =
  | "NO_BUILDING"
  | "INVALID_INPUT"
  | "FLOOR_NOT_FOUND"
  | "ROOM_NOT_FOUND"
  | "DUPLICATE_ROOM_ID"
  | "EXPORT_ERROR";

export class ArchError extends Error {
  readonly code: ArchErrorCode;
  /** What the caller should do next. */
  readonly suggestion: string;
  constructor(code: ArchErrorCode, message: string, suggestion = "") {
    super(message);
    this.name = "ArchError";
    this.code = code;
    this.suggestion = suggestion;
  }
}
