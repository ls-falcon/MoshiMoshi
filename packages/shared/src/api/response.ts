/**
 * Standard API response envelope (AGENTS.md 11.8).
 *
 * Every backend endpoint returns this shape, so both apps type it from here
 * instead of restating the shape (AGENTS.md 2.7: a shared contract is defined
 * exactly once).
 */
export interface ApiResponse<TData> {
  statusCode: number;
  data: TData;
  message: string;
}
