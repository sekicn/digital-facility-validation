// Number only public numeric mappings. Never expose JSON pointers or upstream IDs.
export function metricSources(bindings) {
  const pathsByMetric = new Map()
  const sources = {}
  for (const binding of bindings) {
    sources[binding.id] = [binding, ...(binding.fields ?? [])].map((field, index) => {
      if (field.valueType !== 'number') return null
      const metric = JSON.stringify([index === 0, field.label, field.unit])
      const paths = pathsByMetric.get(metric) ?? new Map()
      pathsByMetric.set(metric, paths)
      if (!paths.has(field.fieldPath)) paths.set(field.fieldPath, paths.size + 1)
      return paths.get(field.fieldPath)
    })
  }
  return sources
}
