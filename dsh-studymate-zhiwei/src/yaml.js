/**
 * Tiny YAML reader for the files StudyMate writes: block mappings, block
 * sequences, inline empty collections, and quoted/plain scalars. It is not a
 * general YAML implementation: no flow mappings, anchors, multi-document
 * streams or block scalars. StudyMate's subject/curriculum/progress files use
 * only the supported subset, which keeps this plugin free of npm dependencies.
 */

function isSequenceItem(text) {
  return text === '-' || text.startsWith('- ');
}

function looksLikeMapping(text) {
  if (text === '' || isSequenceItem(text)) {
    return false;
  }
  const first = text[0];
  if (first === '"' || first === "'" || first === '[' || first === '{') {
    return false;
  }
  return /^[^:]+:(?:\s|$)/.test(text);
}

function splitPair(text) {
  const match = /^([^:]+):(?:\s+(.*))?$/.exec(text);
  if (!match) {
    return null;
  }
  return [match[1].trim(), (match[2] ?? '').trim()];
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value === '[]') {
    return [];
  }
  if (value === '{}') {
    return {};
  }
  if (value === 'null' || value === '~') {
    return null;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value
        .slice(1, -1)
        .replace(/\\"/g, '"')
        .replace(/\\n/g, '\n')
        .replace(/\\\\/g, '\\');
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseMapping(lines, start, indent) {
  const object = {};
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent !== indent || isSequenceItem(line.text)) {
      break;
    }
    const pair = splitPair(line.text);
    if (!pair) {
      throw new Error(`第 ${line.no} 行不是合法的 YAML 映射：${line.text}`);
    }
    const [key, rawValue] = pair;
    index += 1;
    if (rawValue !== '') {
      object[key] = parseScalar(rawValue);
      continue;
    }
    if (index < lines.length && lines[index].indent > indent) {
      const [value, nextIndex] = parseNode(lines, index, lines[index].indent);
      object[key] = value;
      index = nextIndex;
    } else {
      object[key] = null;
    }
  }
  return [object, index];
}

function parseSequence(lines, start, indent) {
  const array = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent !== indent || !isSequenceItem(line.text)) {
      break;
    }
    const rest = line.text === '-' ? '' : line.text.slice(2).trimStart();
    index += 1;
    if (rest === '') {
      if (index < lines.length && lines[index].indent > indent) {
        const [value, nextIndex] = parseNode(lines, index, lines[index].indent);
        array.push(value);
        index = nextIndex;
      } else {
        array.push(null);
      }
    } else if (looksLikeMapping(rest)) {
      // The preprocessor normally rewrites "- key: value" before parsing;
      // this fallback keeps a single pair readable if one slips through.
      const pair = splitPair(rest);
      array.push(pair ? { [pair[0]]: pair[1] === '' ? null : parseScalar(pair[1]) } : parseScalar(rest));
    } else {
      array.push(parseScalar(rest));
    }
  }
  return [array, index];
}

function parseNode(lines, start, indent) {
  return isSequenceItem(lines[start].text)
    ? parseSequence(lines, start, indent)
    : parseMapping(lines, start, indent);
}

/** Parse the YAML subset described at the top of this module. */
export function parseYaml(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const rawLines = source.split(/\r?\n/);
  const lines = [];
  for (let no = 1; no <= rawLines.length; no += 1) {
    const raw = rawLines[no - 1];
    if (raw.trim() === '') {
      continue;
    }
    const indent = raw.match(/^ */)[0].length;
    const body = raw.slice(indent).replace(/\s+$/, '');
    if (body.startsWith('#')) {
      continue;
    }
    // Rewrite "- key: value" into a bare "-" item followed by a nested mapping.
    // Continuation lines of that mapping already sit at indent + 2.
    const inline = /^-\s+(.+)$/.exec(body);
    if (inline && looksLikeMapping(inline[1])) {
      lines.push({ no, indent, text: '-' });
      lines.push({ no, indent: indent + 2, text: inline[1] });
      continue;
    }
    lines.push({ no, indent, text: body });
  }
  if (lines.length === 0) {
    return null;
  }
  const [value, index] = parseNode(lines, 0, lines[0].indent);
  if (index < lines.length) {
    throw new Error(`第 ${lines[index].no} 行的缩进无法解析：${lines[index].text}`);
  }
  return value;
}
