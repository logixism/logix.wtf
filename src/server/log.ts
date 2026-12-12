// What an error says, for the logs: its message only. A failed fetch's error carries the request URL among its
// other properties, and with it any API key in the query string (Last.fm's), which logging the whole error
// would print.
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
