/** Compatibility aliases for the stable HTTP and database semantic conventions (v1.23+ HTTP, v1.33+ DB). */
export const STABLE_ATTRIBUTE_ALIASES = [
  ['http.method', 'http.request.method'],
  ['http.status_code', 'http.response.status_code'],
  ['http.url', 'url.full'],
  ['http.target', 'url.path'],
  ['http.scheme', 'url.scheme'],
  ['http.host', 'server.address'],
  ['http.user_agent', 'user_agent.original'],
  ['http.client_ip', 'client.address'],
  ['db.system', 'db.system.name'],
  ['db.name', 'db.namespace'],
  ['db.operation', 'db.operation.name'],
  ['db.statement', 'db.query.text'],
  ['db.sql.table', 'db.collection.name'],
] as const

export const LEGACY_TO_STABLE_ATTRIBUTE: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(STABLE_ATTRIBUTE_ALIASES),
)
