import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip, createInflateRaw } from "node:zlib";

const BLOCK = 512;

function safeName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("\\") &&
    !name.includes(":") &&
    name.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function tarHeader(name, size) {
  if (!safeName(name) || Buffer.byteLength(name) > 100)
    throw new Error(`Invalid asset name: ${name}`);
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 100);
  header.write("0000644\0", 100, 8);
  header.write("0000000\0", 108, 8);
  header.write("0000000\0", 116, 8);
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12);
  header.write("00000000000\0", 136, 12);
  header.fill(32, 148, 156);
  header.write("0", 156, 1);
  header.write("ustar\0" + "00", 257, 8);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return header;
}

export async function packTarGzip(destination, files) {
  async function* entries() {
    for (const [name, path] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b, "en"))) {
      const file = await stat(path);
      if (!file.isFile()) throw new Error(`Expected a regular file: ${path}`);
      yield tarHeader(name, file.size);
      yield* createReadStream(path);
      if (file.size % BLOCK) yield Buffer.alloc(BLOCK - (file.size % BLOCK));
    }
    yield Buffer.alloc(BLOCK * 2);
  }

  await pipeline(
    Readable.from(entries()),
    createGzip({ level: 6 }),
    createWriteStream(destination, { flags: "wx" }),
  );
}

class ChunkReader {
  constructor(input) {
    this.source = input[Symbol.asyncIterator]();
    this.pending = Buffer.alloc(0);
  }

  async *read(size) {
    let remaining = size;
    while (remaining > 0) {
      if (!this.pending.length) {
        const { done, value } = await this.source.next();
        if (done) throw new Error("Truncated asset archive");
        this.pending = value;
      }
      const length = Math.min(remaining, this.pending.length);
      yield this.pending.subarray(0, length);
      this.pending = this.pending.subarray(length);
      remaining -= length;
    }
  }

  async bytes(size) {
    const pieces = [];
    for await (const chunk of this.read(size)) pieces.push(chunk);
    return Buffer.concat(pieces, size);
  }
}

function tarField(header, start, end) {
  return header.toString("utf8", start, end).split("\0", 1)[0].trim();
}

function paxPath(data) {
  let result;
  for (let cursor = 0; cursor < data.length;) {
    const space = data.indexOf(32, cursor);
    const count = space < 0 ? "" : data.toString("ascii", cursor, space);
    const end = cursor + (/^[1-9][0-9]*$/.test(count) ? Number(count) : 0);
    if (end <= space + 2 || end <= cursor || end > data.length || data[end - 1] !== 10)
      throw new Error("Invalid PAX source archive entry");
    const field = data.toString("utf8", space + 1, end - 1);
    if (field.startsWith("path=")) result = field.slice(5);
    cursor = end;
  }
  return result;
}

/** Visit selected regular files from a verified GitHub source archive in order. */
export async function* readSourceFiles(archive, include) {
  const input = createReadStream(archive);
  const gunzip = createGunzip();
  const stream = input.pipe(gunzip);
  input.on("error", (error) => gunzip.destroy(error));
  try {
    const reader = new ChunkReader(stream);
    let extendedName;
    while (true) {
      const header = await reader.bytes(BLOCK);
      if (header.every((byte) => byte === 0)) break;
      const prefix = tarField(header, 345, 500);
      const name = extendedName ?? [prefix, tarField(header, 0, 100)].filter(Boolean).join("/");
      const sizeText = tarField(header, 124, 136);
      const size = /^[0-7]+$/.test(sizeText) ? Number.parseInt(sizeText, 8) : NaN;
      if (!Number.isSafeInteger(size) || size < 0 || size > 64 * 1024 * 1024)
        throw new Error(`Invalid source archive entry size: ${name}`);
      const type = header[156];
      extendedName = undefined;
      if (type === 76) throw new Error(`Unsupported extended source archive entry: ${name}`);
      if (type === 120) {
        if (size > 65536) throw new Error("PAX source archive entry is too large");
        extendedName = paxPath(await reader.bytes(size));
      } else if ((type === 48 || type === 0) && safeName(name) && include(name))
        yield [name, await reader.bytes(size)];
      else
        for await (const _chunk of reader.read(size)) {
          /* skip unneeded bytes */
        }
      if (size % BLOCK) await reader.bytes(BLOCK - (size % BLOCK));
    }
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

/** The caller checks the archive digest before opening it. */
export async function unpackTarGzip(archive, directory, expected) {
  const input = createReadStream(archive);
  const gunzip = createGunzip();
  const stream = input.pipe(gunzip);
  input.on("error", (error) => gunzip.destroy(error));
  try {
    const reader = new ChunkReader(stream);
    const remaining = new Set(Object.keys(expected));
    while (true) {
      const header = await reader.bytes(BLOCK);
      if (header.every((byte) => byte === 0)) break;
      const name = tarField(header, 0, 100);
      const sizeText = tarField(header, 124, 136);
      const size = /^[0-7]+$/.test(sizeText) ? Number.parseInt(sizeText, 8) : NaN;
      if (
        !safeName(name) ||
        !remaining.delete(name) ||
        header[156] !== 48 ||
        size !== expected[name].bytes ||
        tarField(header, 257, 263) !== "ustar"
      ) {
        throw new Error(`Invalid or unexpected entry in asset archive: ${name}`);
      }
      const destination = join(directory, name);
      await mkdir(dirname(destination), { recursive: true });
      await pipeline(
        Readable.from(reader.read(size)),
        createWriteStream(destination, { flags: "wx" }),
      );
      if (size % BLOCK) await reader.bytes(BLOCK - (size % BLOCK));
    }
    if (remaining.size) throw new Error(`Asset archive is missing: ${[...remaining].join(", ")}`);
  } finally {
    input.destroy();
    stream.destroy();
  }
}

/** Read the known release ZIP through its central directory, with no executable extraction utility. */
export async function unpackIndexZip(archive, directory, expected) {
  const file = await open(archive, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, 65_557);
    const trailer = Buffer.alloc(length);
    await file.read(trailer, 0, length, size - length);
    const marker = trailer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (marker < 0 || marker + 22 > length) throw new Error("Invalid index ZIP trailer");
    const count = trailer.readUInt16LE(marker + 10);
    const directorySize = trailer.readUInt32LE(marker + 12);
    const directoryOffset = trailer.readUInt32LE(marker + 16);
    if (count > 100 || directorySize > 1_000_000 || directoryOffset + directorySize > size) {
      throw new Error("Unexpected index ZIP directory");
    }
    const central = Buffer.alloc(directorySize);
    await file.read(central, 0, directorySize, directoryOffset);
    const remaining = new Set(Object.keys(expected));
    let offset = 0;
    for (let entry = 0; entry < count; entry++) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) {
        throw new Error("Invalid index ZIP entry");
      }
      const nameLength = central.readUInt16LE(offset + 28);
      const name = central.toString("utf8", offset + 46, offset + 46 + nameLength);
      const method = central.readUInt16LE(offset + 10);
      const compressed = central.readUInt32LE(offset + 20);
      const bytes = central.readUInt32LE(offset + 24);
      const localOffset = central.readUInt32LE(offset + 42);
      offset +=
        46 + nameLength + central.readUInt16LE(offset + 30) + central.readUInt16LE(offset + 32);
      if (!Object.hasOwn(expected, name)) continue;
      if (
        !safeName(name) ||
        !remaining.delete(name) ||
        bytes !== expected[name].bytes ||
        (method !== 0 && method !== 8) ||
        compressed === 0
      ) {
        throw new Error(`Unexpected index ZIP entry: ${name}`);
      }
      const local = Buffer.alloc(30);
      await file.read(local, 0, local.length, localOffset);
      if (local.readUInt32LE(0) !== 0x04034b50)
        throw new Error(`Invalid local ZIP header: ${name}`);
      const begin = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (begin + compressed > directoryOffset)
        throw new Error(`Truncated index ZIP entry: ${name}`);
      const destination = join(directory, name);
      if (relative(directory, destination).startsWith("..")) throw new Error("Unexpected ZIP path");
      await mkdir(dirname(destination), { recursive: true });
      const source = createReadStream(archive, { start: begin, end: begin + compressed - 1 });
      const target = createWriteStream(destination, { flags: "wx" });
      await (method === 8
        ? pipeline(source, createInflateRaw(), target)
        : pipeline(source, target));
    }
    if (remaining.size) throw new Error(`Index ZIP is missing: ${[...remaining].join(", ")}`);
  } finally {
    await file.close();
  }
}
