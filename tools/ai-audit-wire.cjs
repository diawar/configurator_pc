'use strict';

// Compact the transport only. The independent auditor still receives every
// alternative, earlier objection, and original evidence identifier.
function packAuditInput(input) {
  if (input.length !== 1 || input[0].role !== 'user') return input;
  let data;
  try { data = JSON.parse(input[0].content); } catch { return input; }

  const counts = new Map();
  const keys = new Set();
  function count(value) {
    if (value === null || !['object', 'string'].includes(typeof value)) return;
    const key = JSON.stringify(value);
    if (key.length >= 40) counts.set(key, (counts.get(key) || 0) + 1);
    if (typeof value === 'object') {
      for (const [field, child] of Object.entries(value)) {
        keys.add(field);
        count(child);
      }
    }
  }
  count(data);
  let referenceField = '$v';
  while (keys.has(referenceField)) referenceField += '_';

  const ids = new Map();
  const values = {};
  function encode(value) {
    if (value === null || !['object', 'string'].includes(typeof value)) return value;
    const key = JSON.stringify(value);
    if (counts.get(key) > 1) {
      let id = ids.get(key);
      if (id === undefined) {
        id = 'v' + ids.size;
        ids.set(key, id);
        values[id] = encodeChildren(value);
      }
      return { [referenceField]: id };
    }
    return encodeChildren(value);
  }
  function encodeChildren(value) {
    if (Array.isArray(value)) return value.map(encode);
    if (typeof value === 'string') return value;
    return Object.fromEntries(Object.entries(value).map(([field, child]) => [field, encode(child)]));
  }
  const audit = encode(data);
  if (!ids.size) return input;
  const content = JSON.stringify({
    encoding: 'Audit the full object in audit. An object with referenceField as its only key stands for the exact value in values under the indicated ID. Resolve recursively. All paths and evidence IDs refer to the expanded audit object.',
    referenceField, values, audit
  });
  return Buffer.byteLength(content) < Buffer.byteLength(input[0].content)
    ? [{ ...input[0], content }] : input;
}
module.exports = { packAuditInput };
