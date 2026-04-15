import * as fs from "fs";
import * as path from "path";
import { VcsIndexObject } from "./types";

const FILE_MAGIC = "AIVCS1\n";
const INDEX_MAGIC = "AIVCSIDX";
const FOOTER_SIZE = 16;

export class VcsStorage {
  private fileSize = 0;

  constructor(private readonly filePath: string) {}

  get path(): string {
    return this.filePath;
  }

  async statSize(): Promise<number> {
    try {
      const st = await fs.promises.stat(this.filePath);
      this.fileSize = st.size;
      return this.fileSize;
    } catch {
      return 0;
    }
  }

  async ensureInitialized(): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });

    if (!fs.existsSync(this.filePath)) {
      await fs.promises.writeFile(this.filePath, FILE_MAGIC, "utf8");
      this.fileSize = Buffer.byteLength(FILE_MAGIC);
      return;
    }

    const st = await fs.promises.stat(this.filePath);
    this.fileSize = st.size;

    if (st.size === 0) {
      await fs.promises.writeFile(this.filePath, FILE_MAGIC, "utf8");
      this.fileSize = Buffer.byteLength(FILE_MAGIC);
      return;
    }

    const fd = await fs.promises.open(this.filePath, "r");
    try {
      const buf = Buffer.alloc(FILE_MAGIC.length);
      await fd.read(buf, 0, buf.length, 0);
      const magic = buf.toString("utf8");
      if (magic !== FILE_MAGIC) {
        const backup = `${this.filePath}.bak-${Date.now()}`;
        await fd.close();
        await fs.promises.rename(this.filePath, backup).catch(() => undefined);
        await fs.promises.writeFile(this.filePath, FILE_MAGIC, "utf8");
        this.fileSize = Buffer.byteLength(FILE_MAGIC);
      }
    } finally {
      try {
        await fd.close();
      } catch {
        // ignore
      }
    }
  }

  async appendRecord(obj: unknown): Promise<number> {
    const json = JSON.stringify(obj);
    const payload = Buffer.from(json, "utf8");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(payload.length, 0);

    if (!this.fileSize) {
      await this.statSize();
    }

    const offset = this.fileSize;
    await fs.promises.appendFile(this.filePath, Buffer.concat([lenBuf, payload]));
    this.fileSize += 4 + payload.length;
    return offset;
  }

  async appendIndexRecord(obj: VcsIndexObject): Promise<number> {
    const offset = await this.appendRecord(obj);
    const footer = Buffer.alloc(FOOTER_SIZE);
    footer.write(INDEX_MAGIC, 0, "utf8");
    footer.writeBigUInt64LE(BigInt(offset), 8);
    await fs.promises.appendFile(this.filePath, footer);
    this.fileSize += FOOTER_SIZE;
    return offset;
  }

  async readRecordAt(offset: number): Promise<any> {
    const fd = await fs.promises.open(this.filePath, "r");
    try {
      const lenBuf = Buffer.alloc(4);
      await fd.read(lenBuf, 0, 4, offset);
      const len = lenBuf.readUInt32LE(0);
      const dataBuf = Buffer.alloc(len);
      await fd.read(dataBuf, 0, len, offset + 4);
      const json = dataBuf.toString("utf8");
      return JSON.parse(json);
    } finally {
      try {
        await fd.close();
      } catch {
        // ignore
      }
    }
  }

  async loadLastIndex(): Promise<{ index: VcsIndexObject; offset: number } | null> {
    const footer = await this.readFooter();
    if (!footer) return null;

    try {
      const record = await this.readRecordAt(footer.offset);
      if (record?.type !== "index") return null;
      return { index: record as VcsIndexObject, offset: footer.offset };
    } catch {
      return null;
    }
  }

  async scanRecords(): Promise<{ offset: number; record: any }[]> {
    const records: { offset: number; record: any }[] = [];
    if (!fs.existsSync(this.filePath)) return records;

    const buf = await fs.promises.readFile(this.filePath);
    this.fileSize = buf.length;

    const dataEnd = this.getDataEnd(buf);
    let offset = FILE_MAGIC.length;

    while (offset + 4 <= dataEnd) {
      const recordOffset = offset;
      const len = buf.readUInt32LE(offset);
      offset += 4;

      if (len <= 0 || offset + len > dataEnd) break;

      const json = buf.subarray(offset, offset + len).toString("utf8");
      offset += len;

      try {
        const record = JSON.parse(json);
        records.push({ offset: recordOffset, record });
      } catch {
        // skip malformed record
      }
    }

    return records;
  }

  private getDataEnd(buffer: Buffer): number {
    if (buffer.length >= FOOTER_SIZE) {
      const magic = buffer
        .subarray(buffer.length - FOOTER_SIZE, buffer.length - FOOTER_SIZE + 8)
        .toString("utf8");
      if (magic === INDEX_MAGIC) {
        return buffer.length - FOOTER_SIZE;
      }
    }
    return buffer.length;
  }

  private async readFooter(): Promise<{ offset: number } | null> {
    try {
      const st = await fs.promises.stat(this.filePath);
      if (st.size < FILE_MAGIC.length + FOOTER_SIZE) return null;

      const fd = await fs.promises.open(this.filePath, "r");
      try {
        const buf = Buffer.alloc(FOOTER_SIZE);
        await fd.read(buf, 0, FOOTER_SIZE, st.size - FOOTER_SIZE);
        const magic = buf.subarray(0, 8).toString("utf8");
        if (magic !== INDEX_MAGIC) return null;
        const offset = Number(buf.readBigUInt64LE(8));
        return { offset };
      } finally {
        try {
          await fd.close();
        } catch {
          // ignore
        }
      }
    } catch {
      return null;
    }
  }
}

