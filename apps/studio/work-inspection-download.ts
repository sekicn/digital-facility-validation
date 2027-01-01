export function inspectionExportScope({ query, device }: { query: string; device?: string }) {
  const params = new URLSearchParams()
  const text = query.trim()
  if (text) params.set('query', text)
  if (device) params.set('device', device)
  return params.toString()
}
