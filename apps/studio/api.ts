export async function api<T = void>(path: string, method = 'GET', body?: unknown,extra?:Record<string,string>): Promise<T> {
  const upload = body instanceof File
  const response = await fetch('/api/' + path, {
    method,
    headers:
      body === undefined
        ? { 'X-Studio': '1',...extra }
        : { ...extra,'X-Studio': '1', 'Content-Type': upload ? (/\.zip$/i.test(body.name)?'application/zip':'model/gltf-binary') : 'application/json' },
    body: upload ? body : JSON.stringify(body),
  })
  if(response.status===204)return undefined as T
  const result=await response.json()
  if (!response.ok) throw Object.assign(Error(result.error || '操作失败'),{status:response.status})
  return result
}
