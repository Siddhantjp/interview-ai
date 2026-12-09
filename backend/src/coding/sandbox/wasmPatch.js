'use strict';

/**
 * Cap a WebAssembly module's linear memory.
 *
 * V8's heap limits do not cover WebAssembly memory, so a guest could otherwise grow it to the 4 GB
 * maximum and starve the host. A module that declares its own memory limit cannot exceed it, so we
 * rewrite the declaration (memory section) to set a maximum.
 */

const PAGE = 65536;

function readLeb(buf, pos) {
  let result = 0;
  let shift = 0;
  let b;
  let i = pos;
  do {
    b = buf[i++];
    result += (b & 0x7f) * 2 ** shift;
    shift += 7;
  } while (b & 0x80);
  return [result, i];
}

function leb(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

/** Walk the top-level sections: [{ id, start (of id byte), contentStart, end }] */
function sections(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x0061736d) throw new Error('not a WebAssembly module');
  const out = [];
  let pos = 8;
  while (pos < buf.length) {
    const start = pos;
    const id = buf[pos++];
    const [size, next] = readLeb(buf, pos);
    out.push({ id, start, contentStart: next, end: next + size });
    pos = next + size;
  }
  return out;
}

/** The first defined memory's limits: { initial, max|null, flag }. Throws if memory is imported or absent. */
function readMemoryLimits(buf) {
  const mem = sections(buf).find((s) => s.id === 5);
  if (!mem) throw new Error('the module has no memory section (memory is imported or absent), so it cannot be capped by patching');
  const [count, pos0] = readLeb(buf, mem.contentStart);
  let pos = pos0;
  if (count < 1) throw new Error('empty memory section');
  const flag = buf[pos++];
  if (flag > 0x01) throw new Error(`unsupported memory flag ${flag} (shared or 64-bit memory)`);
  const [initial, p2] = readLeb(buf, pos);
  const max = flag === 0x01 ? readLeb(buf, p2)[0] : null;
  return { initial, max, flag, count };
}

/** Return a copy of the module whose (single) memory has a maximum of at most `maxPages`. */
function capMemory(buf, maxPages) {
  const { initial, max, count } = readMemoryLimits(buf);
  if (count !== 1) throw new Error('modules with several memories are not supported');
  if (initial > maxPages) throw new Error(`the module needs ${initial} pages (${Math.round((initial * PAGE) / 1048576)} MB) to start, above the cap of ${maxPages}`);
  const newMax = max == null ? maxPages : Math.min(max, maxPages);
  const mem = sections(buf).find((s) => s.id === 5);
  const content = Buffer.concat([leb(1), Buffer.from([0x01]), leb(initial), leb(newMax)]);
  return Buffer.concat([buf.subarray(0, mem.start), Buffer.from([5]), leb(content.length), content, buf.subarray(mem.end)]);
}

module.exports = { capMemory, readMemoryLimits, PAGE };
