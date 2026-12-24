/** Wilson 95% interval: honest about small samples, and never outside [0, 1]. */
export function wilson(successes, total, z = 1.96) {
  if (!total) return null
  const p = successes / total
  const centre = p + z * z / (2 * total)
  const margin = z * Math.sqrt(p * (1 - p) / total + z * z / (4 * total * total))
  const scale = 1 + z * z / total
  return [Math.max(0, (centre - margin) / scale), Math.min(1, (centre + margin) / scale)]
}

export function classification(results) {
  const count = (conflict, found) => results.filter((result) => result.conflict === conflict && result.found === found).length
  const tp = count(true, true), fn = count(true, false), fp = count(false, true), tn = count(false, false)
  const precision = tp + fp ? tp / (tp + fp) : null
  const recall = tp + fn ? tp / (tp + fn) : null
  return {
    tp, fp, fn, tn, precision, recall,
    f1: precision && recall ? 2 * precision * recall / (precision + recall) : 0,
    precisionCi95: wilson(tp, tp + fp),
    recallCi95: wilson(tp, tp + fn),
  }
}
