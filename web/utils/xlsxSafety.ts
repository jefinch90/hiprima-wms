const MAX_XLSX_BYTES = 10 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2048;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_WORKSHEET_XML_BYTES = 96 * 1024 * 1024;
const MAX_XML_TAG_BYTES = 64 * 1024;

type ZipEntry = {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  flags: number;
  method: number;
};

type StreamableZipEntry = JSZipObject & {
  internalStream(type: "uint8array"): JSZipStreamHelper<Uint8Array>;
};

const unsafeRuleIds = new Set([
  "proto",
  ...Object.getOwnPropertyNames(Object.prototype),
]);

function readU16(view: DataView, offset: number) {
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number) {
  return view.getUint32(offset, true);
}

function decodeZipName(bytes: Uint8Array, utf8: boolean) {
  if (!utf8 && bytes.some((byte) => byte > 0x7f)) {
    throw new Error("Nama file di dalam XLSX tidak valid.");
  }

  try {
    return new TextDecoder(utf8 ? "utf-8" : "ascii", {
      fatal: true,
    }).decode(bytes);
  } catch {
    throw new Error("Nama file di dalam XLSX tidak valid.");
  }
}

function validateZipPath(name: string) {
  if (
    !name ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.includes(":") ||
    name.includes("\0")
  ) {
    throw new Error("Jalur file di dalam XLSX tidak aman.");
  }

  const parts = name.split("/");
  const pathParts = name.endsWith("/") ? parts.slice(0, -1) : parts;
  if (
    pathParts.some(
      (part) => !part || part === "." || part === ".." || unsafeRuleIds.has(part),
    )
  ) {
    throw new Error("Jalur file di dalam XLSX tidak aman.");
  }
}

function skipExtraFields(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number,
) {
  const end = start + length;
  if (end > bytes.length) {
    throw new Error("Struktur XLSX tidak valid.");
  }

  for (let offset = start; offset < end;) {
    if (offset + 4 > end) {
      throw new Error("Struktur XLSX tidak valid.");
    }

    const id = readU16(view, offset);
    const fieldLength = readU16(view, offset + 2);
    offset += 4 + fieldLength;

    if (offset > end || id === 0x0001) {
      throw new Error("Format XLSX ZIP64 tidak didukung.");
    }
  }
}

function inspectZip(bytes: Uint8Array): ZipEntry[] {
  if (bytes.length < 22 || bytes.length > MAX_XLSX_BYTES) {
    throw new Error("File XLSX tidak valid atau melebihi 10 MB.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;

  for (let offset = bytes.length - 22; offset >= searchStart; offset -= 1) {
    if (
      readU32(view, offset) === 0x06054b50 &&
      offset + 22 + readU16(view, offset + 20) === bytes.length
    ) {
      eocd = offset;
      break;
    }
  }

  if (eocd < 0) {
    throw new Error("Struktur ZIP XLSX tidak valid.");
  }

  const diskNumber = readU16(view, eocd + 4);
  const centralDisk = readU16(view, eocd + 6);
  const diskEntries = readU16(view, eocd + 8);
  const entryCount = readU16(view, eocd + 10);
  const centralSize = readU32(view, eocd + 12);
  const centralOffset = readU32(view, eocd + 16);

  if (
    diskNumber !== 0 ||
    centralDisk !== 0 ||
    diskEntries !== entryCount ||
    entryCount === 0 ||
    entryCount === 0xffff ||
    entryCount > MAX_ZIP_ENTRIES ||
    centralOffset + centralSize !== eocd
  ) {
    throw new Error("Struktur XLSX ZIP tidak didukung atau tidak valid.");
  }

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  const dataRanges: Array<[number, number]> = [];
  let totalUncompressed = 0;
  let offset = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > eocd || readU32(view, offset) !== 0x02014b50) {
      throw new Error("Direktori XLSX ZIP tidak valid.");
    }

    const flags = readU16(view, offset + 8);
    const method = readU16(view, offset + 10);
    const compressedSize = readU32(view, offset + 20);
    const uncompressedSize = readU32(view, offset + 24);
    const nameLength = readU16(view, offset + 28);
    const extraLength = readU16(view, offset + 30);
    const commentLength = readU16(view, offset + 32);
    const entryDisk = readU16(view, offset + 34);
    const localOffset = readU32(view, offset + 42);
    const centralEnd = offset + 46 + nameLength + extraLength + commentLength;

    if (
      centralEnd > eocd ||
      entryDisk !== 0 ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      (flags & 0x2041) !== 0 ||
      (method !== 0 && method !== 8)
    ) {
      throw new Error("Format XLSX ZIP tidak didukung atau tidak valid.");
    }

    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = decodeZipName(nameBytes, (flags & 0x0800) !== 0);
    validateZipPath(name);
    if (names.has(name)) {
      throw new Error("Nama file ganda ditemukan di dalam XLSX.");
    }
    names.add(name);

    skipExtraFields(bytes, view, offset + 46 + nameLength, extraLength);

    if (
      uncompressedSize > MAX_ENTRY_BYTES ||
      totalUncompressed + uncompressedSize > MAX_UNCOMPRESSED_BYTES
    ) {
      throw new Error("Isi XLSX melebihi batas ukuran yang aman.");
    }
    totalUncompressed += uncompressedSize;

    if (localOffset + 30 > centralOffset || readU32(view, localOffset) !== 0x04034b50) {
      throw new Error("Header file XLSX ZIP tidak valid.");
    }

    const localFlags = readU16(view, localOffset + 6);
    const localMethod = readU16(view, localOffset + 8);
    const localNameLength = readU16(view, localOffset + 26);
    const localExtraLength = readU16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    const localName = decodeZipName(
      bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength),
      (localFlags & 0x0800) !== 0,
    );

    if (
      localName !== name ||
      localMethod !== method ||
      (localFlags & 0x2041) !== 0 ||
      (localFlags & 0x0008) !== (flags & 0x0008) ||
      dataStart > centralOffset ||
      dataEnd > centralOffset
    ) {
      throw new Error("Header file XLSX ZIP tidak konsisten.");
    }

    skipExtraFields(bytes, view, localOffset + 30 + localNameLength, localExtraLength);

    if ((flags & 0x0008) === 0) {
      const localCompressedSize = readU32(view, localOffset + 18);
      const localUncompressedSize = readU32(view, localOffset + 22);
      const localCrc = readU32(view, localOffset + 14);
      const centralCrc = readU32(view, offset + 16);
      if (
        localCompressedSize !== compressedSize ||
        localUncompressedSize !== uncompressedSize ||
        localCrc !== centralCrc
      ) {
        throw new Error("Ukuran file XLSX ZIP tidak konsisten.");
      }
    }

    dataRanges.push([localOffset, dataEnd]);
    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      localOffset,
      flags,
      method,
    });
    offset = centralEnd;
  }

  if (offset !== eocd) {
    throw new Error("Direktori XLSX ZIP tidak konsisten.");
  }

  dataRanges.sort((a, b) => a[0] - b[0]);
  for (let index = 1; index < dataRanges.length; index += 1) {
    if (dataRanges[index][0] < dataRanges[index - 1][1]) {
      throw new Error("Data file XLSX ZIP saling tumpang tindih.");
    }
  }

  return entries;
}

function decodeXmlAttribute(value: string) {
  return value.replace(
    /&(?:#x([0-9a-f]+)|#([0-9]+)|amp|lt|gt|quot|apos);/gi,
    (entity, hex: string | undefined, decimal: string | undefined) => {
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      if (decimal) return String.fromCodePoint(Number.parseInt(decimal, 10));
      const named: Record<string, string> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
      };
      return named[entity.toLowerCase()] ?? entity;
    },
  );
}

function validateRuleTag(tag: string) {
  if (!/^<x14:cfRule(?:\s|\/?>)/.test(tag)) return;
  const id = /\bid\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2];
  if (id && unsafeRuleIds.has(decodeXmlAttribute(id))) {
    throw new Error(
      "File ditolak: aturan conditional formatting XLSX memakai ID yang tidak aman.",
    );
  }
}

async function inspectEntryBytes(
  entry: JSZipObject,
  expectedSize: number,
  consume?: (chunk: Uint8Array) => void,
) {
  const stream = (entry as StreamableZipEntry).internalStream("uint8array");
  let byteCount = 0;
  let settled = false;

  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      stream.pause();
      reject(error);
    };

    stream
      .on("data", (chunk) => {
        if (settled) return;
        byteCount += chunk.byteLength;
        if (byteCount > expectedSize) {
          fail(new Error("Ukuran hasil dekompresi XLSX tidak konsisten."));
          return;
        }
        try {
          consume?.(chunk);
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      })
      .on("error", fail)
      .on("end", () => {
        if (settled) return;
        if (byteCount !== expectedSize) {
          fail(new Error("Ukuran hasil dekompresi XLSX tidak konsisten."));
          return;
        }
        settled = true;
        resolve();
      });

    stream.resume();
  });
}

async function inspectWorksheetXml(entry: JSZipObject, expectedSize: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tag = "";
  let quoted: string | null = null;
  let inComment = false;
  let inCdata = false;
  let commentEnd = "";
  let cdataEnd = "";

  const consume = (text: string) => {
    for (const char of text) {
      if (inComment) {
        commentEnd = (commentEnd + char).slice(-3);
        if (commentEnd === "-->") {
          inComment = false;
          commentEnd = "";
        }
        continue;
      }

      if (inCdata) {
        cdataEnd = (cdataEnd + char).slice(-3);
        if (cdataEnd === "]]>") {
          inCdata = false;
          cdataEnd = "";
        }
        continue;
      }

      if (!tag) {
        if (char === "<") tag = "<";
        continue;
      }

      tag += char;
      if (tag === "<!--") {
        tag = "";
        inComment = true;
        continue;
      }
      if (tag === "<![CDATA[") {
        tag = "";
        inCdata = true;
        continue;
      }
      if (tag.startsWith("<!DOCTYPE")) {
        throw new Error("DOCTYPE tidak didukung dalam file XLSX.");
      }

      if (quoted) {
        if (char === quoted) quoted = null;
      } else if (char === '"' || char === "'") {
        quoted = char;
      } else if (char === ">") {
        validateRuleTag(tag);
        tag = "";
      }

      if (tag.length > MAX_XML_TAG_BYTES) {
        throw new Error("Tag XML XLSX melebihi batas ukuran yang aman.");
      }
    }
  };

  await inspectEntryBytes(entry, expectedSize, (chunk) => {
    let text: string;
    try {
      text = decoder.decode(chunk, { stream: true });
    } catch {
      throw new Error("Worksheet XLSX bukan XML UTF-8 yang valid.");
    }
    consume(text);
  });
  consume(decoder.decode());
  if (tag || quoted || inComment || inCdata) {
    throw new Error("Worksheet XLSX memiliki struktur XML tidak lengkap.");
  }
}

export async function assertSafeXlsx(
  input: ArrayBuffer | Uint8Array,
  maxBytes = MAX_XLSX_BYTES,
) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > maxBytes) {
    throw new Error(`File XLSX melebihi batas ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  }

  const entries = inspectZip(bytes);
  const worksheetEntries = entries.filter((entry) =>
    /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name),
  );
  if (!worksheetEntries.length) {
    throw new Error("File XLSX tidak memiliki worksheet.");
  }
  let totalWorksheetBytes = 0;

  for (const entry of worksheetEntries) {
    totalWorksheetBytes += entry.uncompressedSize;
    if (totalWorksheetBytes > MAX_TOTAL_WORKSHEET_XML_BYTES) {
      throw new Error("Total worksheet XLSX melebihi batas ukuran yang aman.");
    }
  }

  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(bytes);
  if (Object.keys(zip.files).length !== entries.length) {
    throw new Error("Jumlah file di dalam XLSX tidak konsisten.");
  }

  const worksheetNames = new Set(worksheetEntries.map((entry) => entry.name));
  for (const metadata of entries) {
    const entry = zip.files[metadata.name];
    if (!entry || (entry.unsafeOriginalName && entry.unsafeOriginalName !== metadata.name)) {
      throw new Error("Nama entri XLSX tidak konsisten.");
    }
    if (entry.dir) {
      if (metadata.uncompressedSize !== 0 || worksheetNames.has(metadata.name)) {
        throw new Error("Direktori XLSX tidak valid.");
      }
      continue;
    }
    if (worksheetNames.has(metadata.name)) {
      await inspectWorksheetXml(entry, metadata.uncompressedSize);
    } else {
      await inspectEntryBytes(entry, metadata.uncompressedSize);
    }
  }
}

export async function readSafeXlsx(
  file: File,
  maxBytes = MAX_XLSX_BYTES,
) {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    throw new Error("Gunakan file Excel .xlsx.");
  }
  if (file.size > maxBytes) {
    throw new Error(
      `File XLSX melebihi batas ${Math.floor(maxBytes / 1024 / 1024)} MB.`,
    );
  }

  const buffer = await file.arrayBuffer();
  await assertSafeXlsx(buffer, maxBytes);
  return buffer;
}
import type {
  JSZipObject,
  JSZipStreamHelper,
} from "jszip";

