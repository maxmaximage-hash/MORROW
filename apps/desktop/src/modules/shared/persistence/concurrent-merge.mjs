function jsonEquivalent(left, right) {
  if (Object.is(left, right)) return true;
  if (left === undefined || right === undefined) return left === right;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function mergeArrayItemKey(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  if (value.id !== undefined && value.id !== null && String(value.id)) return `id:${String(value.id)}`;
  if (value.name !== undefined && value.name !== null && String(value.name)) return `name:${String(value.type || value.contentType || "")}::${String(value.name)}`;
  return "";
}

function mergeKeyedArray(base = [], current = [], incoming = []) {
  const baseMap = new Map(base.map((item) => [mergeArrayItemKey(item), item]));
  const currentMap = new Map(current.map((item) => [mergeArrayItemKey(item), item]));
  const incomingMap = new Map(incoming.map((item) => [mergeArrayItemKey(item), item]));
  const baseOrder = base.map(mergeArrayItemKey);
  const currentOrder = current.map(mergeArrayItemKey);
  const incomingOrder = incoming.map(mergeArrayItemKey);
  const orderChanged = (order) => order.length !== baseOrder.length || order.some((key, index) => key !== baseOrder[index]);
  const chosenOrder = orderChanged(incomingOrder) || !orderChanged(currentOrder) ? incomingOrder : currentOrder;
  const keys = [...new Set([...chosenOrder, ...incomingOrder, ...currentOrder, ...baseOrder])];
  const merged = [];
  for (const key of keys) {
    const hasBase = baseMap.has(key);
    const hasCurrent = currentMap.has(key);
    const hasIncoming = incomingMap.has(key);
    if (!hasIncoming && hasBase) {
      if (hasCurrent && !jsonEquivalent(currentMap.get(key), baseMap.get(key))) merged.push(currentMap.get(key));
      continue;
    }
    if (!hasCurrent && hasBase) {
      if (hasIncoming && !jsonEquivalent(incomingMap.get(key), baseMap.get(key))) merged.push(incomingMap.get(key));
      continue;
    }
    if (hasIncoming && hasCurrent) {
      merged.push(mergeConcurrentValue(hasBase ? baseMap.get(key) : undefined, currentMap.get(key), incomingMap.get(key)));
    } else if (hasIncoming) {
      merged.push(incomingMap.get(key));
    } else if (hasCurrent) {
      merged.push(currentMap.get(key));
    }
  }
  return merged;
}

export function mergeConcurrentValue(base, current, incoming) {
  if (jsonEquivalent(incoming, base)) return cloneJson(current);
  if (jsonEquivalent(current, base)) return cloneJson(incoming);
  if (Array.isArray(current) && Array.isArray(incoming) && Array.isArray(base)) {
    const values = [...base, ...current, ...incoming];
    const keyed = values.length > 0 && values.every((value) => value === null || mergeArrayItemKey(value));
    return keyed ? mergeKeyedArray(base, current, incoming) : cloneJson(incoming);
  }
  if (current && incoming && typeof current === "object" && typeof incoming === "object" && !Array.isArray(current) && !Array.isArray(incoming)) {
    const baseObject = base && typeof base === "object" && !Array.isArray(base) ? base : {};
    const keys = new Set([...Object.keys(baseObject), ...Object.keys(current), ...Object.keys(incoming)]);
    const merged = {};
    for (const key of keys) merged[key] = mergeConcurrentValue(baseObject[key], current[key], incoming[key]);
    return merged;
  }
  return cloneJson(incoming);
}
