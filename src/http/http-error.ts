/**
 * Status-carrying error.
 *
 * Lives in its own module so low-level helpers (body limits, parsers) can throw
 * it without importing the whole server. `server.ts` re-exports it, so existing
 * `import { HttpError } from "./server.js"` keeps working.
 */
export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}
