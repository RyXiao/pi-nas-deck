// 零依赖最小 zip 读取器（docx / xlsx 共用）。
// zip 中央目录在文件尾，必须完整读取；只支持 store(0) 与 deflate(8)——
// Office 文档实际只用这两种压缩方式。
import { inflateRawSync } from "node:zlib";

const EOCD_SIG = 0x06054b50;
const CDIR_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/**
 * 读取 zip 条目。
 * @param {Buffer} buffer
 * @param {string[]} [names] 只解压这些条目（空/省略 = 全部）
 * @param {string} [label] 报错信息里用的文件名描述
 * @returns {Map<string, Buffer>} name -> 解压后的字节
 */
export function readZipEntries(buffer, names, label = "Office 文件") {
  const want = names && names.length ? new Set(names) : null;
  // 找 EOCD：从尾部回扫最多 64KB（zip 注释上限）
  let eocd = -1;
  const scanStart = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= scanStart; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`不是有效的${label}（zip）`);
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CDIR_SIG) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    if (want && !want.has(name)) continue;
    // 本地头：文件名/扩展字段长度可与中央目录不同，须以本地头为准计算数据起点
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIG) throw new Error("zip 本地头损坏");
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = buffer.subarray(dataStart, dataStart + compSize);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data));
    else throw new Error(`不支持的 zip 压缩方式: ${method}`);
    if (want && out.size === want.size) break;
  }
  return out;
}
// ===== 大文件友好：基于文件句柄按需读取（不把整个 zip 读进内存）=====
import { closeSync, openSync, readSync, statSync } from "node:fs";

/**
 * 打开 zip 并只解析中央目录（不解压任何条目）。
 * @param {string} filePath
 * @returns {{ entries: Map<string, {method:number, compSize:number, localOffset:number}>, size:number, read:(name:string)=>Buffer|null, close:()=>void }}
 */
export function openZip(filePath) {
  const size = statSync(filePath).size;
  const fd = openSync(filePath, "r");
  const readAt = (offset, length) => {
    const buf = Buffer.alloc(length);
    const got = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, got);
  };
  try {
    // EOCD 在尾部 64KB 内
    const tailLen = Math.min(size, 65_557);
    const tail = readAt(size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("不是有效的 zip");
    const count = tail.readUInt16LE(eocd + 10);
    const cdirSize = tail.readUInt32LE(eocd + 12);
    const cdirOffset = tail.readUInt32LE(eocd + 16);
    const cdir = readAt(cdirOffset, Math.min(cdirSize, 16 * 1024 * 1024));
    const entries = new Map();
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cdir.length || cdir.readUInt32LE(p) !== CDIR_SIG) break;
      const method = cdir.readUInt16LE(p + 10);
      const compSize = cdir.readUInt32LE(p + 20);
      const nameLen = cdir.readUInt16LE(p + 28);
      const extraLen = cdir.readUInt16LE(p + 30);
      const commentLen = cdir.readUInt16LE(p + 32);
      const localOffset = cdir.readUInt32LE(p + 42);
      const name = cdir.toString("utf8", p + 46, p + 46 + nameLen);
      entries.set(name, { method, compSize, localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return {
      entries,
      size,
      read(name) {
        const meta = entries.get(name);
        if (!meta) return null;
        const local = readAt(meta.localOffset, 30);
        if (local.length < 30 || local.readUInt32LE(0) !== LOCAL_SIG) return null;
        const lNameLen = local.readUInt16LE(26);
        const lExtraLen = local.readUInt16LE(28);
        const data = readAt(meta.localOffset + 30 + lNameLen + lExtraLen, meta.compSize);
        if (meta.method === 0) return Buffer.from(data);
        if (meta.method === 8) return inflateRawSync(data);
        throw new Error(`不支持的 zip 压缩方式: ${meta.method}`);
      },
      close() {
        closeSync(fd);
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
