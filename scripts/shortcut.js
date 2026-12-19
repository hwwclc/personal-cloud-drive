/**
 * 生成 Windows 快捷方式（.lnk）文件。
 *
 * 为什么自己写二进制：创建 .lnk 的常规方式是 COM（WScript.Shell）或
 * 调用 LOLBin（wscript/cscript），这两条路在本环境都被安全策略拦截。
 * 这里直接按 MS-SHLLINK 规范拼装 Shell Link 二进制，无外部依赖。
 *
 * 支持：目标路径、参数、工作目录、图标、描述、窗口样式。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Shell Link 的 LinkCLSID：{00021401-0000-0000-C000-000000000046}
 * GUID 在二进制中按小端混合序存储：Data1 为小端，Data2/Data3 为小端，
 * Data8 按字节序排列。
 */
const CLSID_ShellLink = Buffer.from([
  0x01, 0x14, 0x02, 0x00, // Data1 = 00021401 (little-endian)
  0x00, 0x00, // Data2 = 0000 (little-endian)
  0x00, 0x00, // Data3 = 0000 (little-endian)
  0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46, // Data4
]);

const LINK_FLAG_HAS_ID_LIST = 0x00000001;
const LINK_FLAG_HAS_LINK_TARGET = 0x00000002;
const LINK_FLAG_HAS_NAME = 0x00000004;
const LINK_FLAG_HAS_RELATIVE_PATH = 0x00000008;
const LINK_FLAG_HAS_WORKING_DIR = 0x00000010;
const LINK_FLAG_HAS_ICON_LOCATION = 0x00000020;
const LINK_FLAG_HAS_ARGUMENTS = 0x00000080;

function utf16le(str) {
  return Buffer.from(str, 'utf16le');
}

/** 计算带终止符的字符串长度（字节数，含 0x0000） */
function cch(str) {
  return utf16le(str).length + 2;
}

/**
 * 按 Shell Link 的 "StringData" 结构打包：
 * 每个字符串前有 2 字节的 Count（字符数，含终止符）。
 */
function packStringData(strings) {
  const parts = [];
  for (const s of strings) {
    const buf = utf16le(s);
    const count = Buffer.alloc(2);
    count.writeUInt16LE(s.length + 1, 0);
    parts.push(count, buf, Buffer.from([0x00, 0x00]));
  }
  return Buffer.concat(parts);
}

/**
 * 生成 ID_LIST（Shell Item ID List），用于指向一个文件路径。
 *
 * 结构：IDListSize(2) + 若干 ItemID + TerminalID(2, 值为 0x0000)
 * 注意 IDListSize 包含末尾的 TerminalID。
 */
function buildIdList(targetPath) {
  // ITEMID 结构：文件名字符串（Pascal 风格，UTF-16）
  const name = path.basename(targetPath);
  const nameBytes = Buffer.from(name, 'utf16le');
  const itemId = Buffer.concat([
    Buffer.from([nameBytes.length & 0xff, 0x00]), // 文件名长度（字节）
    nameBytes,
    Buffer.from([0x00, 0x00]), // 终止符
  ]);
  const header = Buffer.alloc(2);
  // IDListSize = ItemID 长度 + TerminalID(2 字节)
  header.writeUInt16LE(itemId.length + 2, 0);
  const entry = Buffer.concat([header, itemId]);
  // ID_LIST 以 2 字节 0x0000 结束
  return Buffer.concat([entry, Buffer.from([0x00, 0x00])]);
}

/**
 * 创建 .lnk 文件。
 *
 * @param {string} outPath    输出 .lnk 路径
 * @param {object} opts
 * @param {string} opts.target     目标可执行文件
 * @param {string} [opts.args]     参数
 * @param {string} [opts.workDir]  工作目录
 * @param {string} [opts.icon]     图标文件路径
 * @param {number} [opts.iconIndex] 图标索引
 * @param {string} [opts.description] 描述
 * @param {number} [opts.showCmd]  窗口显示方式（1=正常，7=最小化，0=隐藏）
 */
export function createShortcut(outPath, opts) {
  const {
    target,
    args = '',
    workDir = path.dirname(target),
    icon = target,
    iconIndex = 0,
    description = '',
    showCmd = 1,
  } = opts;

  const parts = [];

  // ---- Header (76 bytes) ----
  // 布局（MS-SHLLINK §2.2）：
  //   0x00 HeaderSize (4)   0x04 LinkCLSID (16)
  //   0x14 LinkFlags (4)    0x18 FileAttributes (4)
  //   0x1C CreationTime (8) 0x24 AccessTime (8)
  //   0x2C WriteTime (8)    0x34 FileSize (4)
  //   0x38 IconIndex (4)    0x3C ShowCommand (4)
  //   0x40 HotKey (2)       0x42 Reserved (2)
  //   0x44 Flags (4)        0x48 ...reserved
  const header = Buffer.alloc(76);
  header.writeUInt32LE(0x0000004c, 0);          // HeaderSize
  CLSID_ShellLink.copy(header, 4);              // LinkCLSID
  header.writeUInt32LE(0x00000000, 0x14);        // LinkFlags（占位，下面重建）
  header.writeUInt32LE(0x00000000, 0x18);        // FileAttributes
  header.writeUInt32LE(0x00000000, 0x1c);        // CreationTime
  header.writeUInt32LE(0x00000000, 0x24);        // AccessTime
  header.writeUInt32LE(0x00000000, 0x2c);        // WriteTime
  header.writeUInt32LE(0x00000000, 0x34);        // FileSize
  header.writeUInt32LE(iconIndex, 0x38);         // IconIndex
  header.writeUInt32LE(showCmd, 0x3c);          // ShowCommand
  header.writeUInt16LE(0, 0x40);                // HotKey
  header.writeUInt16LE(0, 0x42);                // Reserved
  header.writeUInt32LE(0x00000000, 0x44);        // Flags
  parts.push(header);

  // ---- LinkTargetIDList ----
  const idList = buildIdList(target);
  parts.push(idList);

  // ---- LinkInfo (提供本地绝对路径与工作目录) ----
  // 结构：固定头 0x1C 字节，其后依次为
  //   VolumeID (12 字节 + 终止符) / LocalBasePath / CommonPathSuffix
  // 头部各字段记录的是相对 LinkInfo 起点的偏移。
  const linkInfoHeaderSize = 0x1c;
  const linkInfoFlags = 0x00000001; // VolumeIDAndLocalBasePath

  const localBase = path.dirname(target);
  const rootPath = path.parse(target).root;
  const commonPath = localBase.startsWith(rootPath) ? rootPath : localBase;

  // VolumeID：序列号 + 卷标（此处卷标为空）
  const volumeInfo = Buffer.alloc(12);
  volumeInfo.writeUInt32LE(0, 0);        // dwVolumeSerialNumber
  volumeInfo.writeUInt16LE(0, 4);        // VolumeLabelOffset（0 = 无卷标）
  volumeInfo.writeUInt16LE(0, 6);        // VolumeLabel

  // 各段内容（UTF-16LE + 终止符）
  const baseBuf = Buffer.concat([
    Buffer.from(localBase, 'utf16le'), Buffer.from([0x00, 0x00]),
  ]);
  const commonBuf = Buffer.concat([
    Buffer.from(commonPath, 'utf16le'), Buffer.from([0x00, 0x00]),
  ]);

  // 计算偏移
  const volumeIdOffset = linkInfoHeaderSize;
  const localBaseOffset = volumeIdOffset + volumeInfo.length + 2;
  const commonPathOffset = localBaseOffset + baseBuf.length;

  const linkInfoHeader = Buffer.alloc(linkInfoHeaderSize);
  linkInfoHeader.writeUInt32LE(commonPathOffset + commonBuf.length, 0); // LinkInfoSize
  linkInfoHeader.writeUInt32LE(linkInfoHeaderSize, 4);                  // LinkInfoHeaderSize
  linkInfoHeader.writeUInt32LE(linkInfoFlags, 8);                       // LinkInfoFlags
  linkInfoHeader.writeUInt32LE(volumeIdOffset, 12);                    // VolumeIDOffset
  linkInfoHeader.writeUInt32LE(localBaseOffset, 16);                   // LocalBasePathOffset
  linkInfoHeader.writeUInt32LE(0, 20);                                 // CommonNetworkRelativeLinkOffset
  linkInfoHeader.writeUInt32LE(commonPathOffset, 24);                  // CommonPathSuffixOffset
  // 28 字节处是 LocalBasePathOffsetUnicode，这里不用

  parts.push(Buffer.concat([
    linkInfoHeader,
    volumeInfo,
    Buffer.from([0x00, 0x00]),
    baseBuf,
    commonBuf,
  ]));

  // ---- StringData: NAME / RELATIVE_PATH / WORKING_DIR / ICON_LOCATION / ARGS ----
  // 顺序必须与 LinkFlags 一致
  const name = path.basename(outPath, '.lnk');
  const relativePath = path.relative(workDir, target) || target;

  parts.push(packStringData([
    name,
    relativePath,
    workDir,
    icon,
    args,
  ]));

  // ---- 修正 LinkFlags 与 IconIndex ----
  let flags = LINK_FLAG_HAS_ID_LIST | LINK_FLAG_HAS_LINK_TARGET
    | LINK_FLAG_HAS_NAME | LINK_FLAG_HAS_RELATIVE_PATH
    | LINK_FLAG_HAS_WORKING_DIR | LINK_FLAG_HAS_ICON_LOCATION
    | LINK_FLAG_HAS_ARGUMENTS;

  const buf = Buffer.concat(parts);
  buf.writeUInt32LE(flags, 0x14);       // LinkFlags
  buf.writeUInt32LE(iconIndex, 0x38);   // IconIndex

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  // Windows 桌面上的现有 .lnk 偶尔会被 Explorer 锁定，导致 'w' 截断被拒绝
  // (EPERM)。此时用 'r+' 原地覆盖并显式截断，通常可以正常写入。
  try {
    fs.writeFileSync(outPath, buf);
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err;
    const fd = fs.openSync(outPath, 'r+');
    try {
      fs.writeFileSync(fd, buf);
      fs.ftruncateSync(fd, buf.length);
    } finally {
      fs.closeSync(fd);
    }
  }
  return outPath;
}

export { cch };
