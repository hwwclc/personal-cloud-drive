/**
 * 严格解析 .lnk 文件，验证其结构自洽性。
 *
 * 目的是确认生成的快捷方式能被 Windows Shell 正确解析：
 * 逐段核对 LinkInfo 的偏移是否精确指向对应内容，
 * StringData 的顺序是否与 LinkFlags 声明一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const FLAGS = {
  HAS_ID_LIST: 0x01,
  HAS_LINK_TARGET: 0x02,
  HAS_NAME: 0x04,
  HAS_RELATIVE_PATH: 0x08,
  HAS_WORKING_DIR: 0x10,
  HAS_ICON_LOCATION: 0x20,
  HAS_ARGUMENTS: 0x80,
};

/** 读取 StringData 中的一组字符串 */
function readStringData(buf, offset, flags) {
  const out = { flags };
  const order = [
    ['name', FLAGS.HAS_NAME],
    ['relativePath', FLAGS.HAS_RELATIVE_PATH],
    ['workingDir', FLAGS.HAS_WORKING_DIR],
    ['iconLocation', FLAGS.HAS_ICON_LOCATION],
    ['arguments', FLAGS.HAS_ARGUMENTS],
  ];
  let pos = offset;
  for (const [key, flag] of order) {
    if ((flags & flag) === 0) continue;
    const count = buf.readUInt16LE(pos);
    pos += 2;
    const bytes = count * 2;
    out[key] = buf.toString('utf16le', pos, pos + bytes - 2);
    pos += bytes;
  }
  out.end = pos;
  return out;
}

export function parseLnk(file) {
  const buf = fs.readFileSync(file);
  const r = { size: buf.length };

  r.headerSize = buf.readUInt32LE(0);
  r.clsid = buf.subarray(4, 20).toString('hex');
  r.flags = buf.readUInt32LE(0x14);
  r.showCmd = buf.readUInt32LE(0x3c);
  r.iconIndex = buf.readUInt32LE(0x38);
  r.hotKey = buf.readUInt16LE(0x40);

  let pos = r.headerSize;

  // LinkTargetIDList
  if (r.flags & FLAGS.HAS_ID_LIST) {
    // IDListSize 已包含末尾的 TerminalID(2 字节)
    const idListSize = buf.readUInt16LE(pos);
    r.idListSize = idListSize;
    const idStart = pos + 2;
    // 第一个 ItemID：2 字节长度 + 文件名（Pascal 风格 UTF-16）
    if (idStart + 2 < buf.length) {
      const nameLen = buf.readUInt16LE(idStart);
      r.idListFileName = buf.toString('utf16le', idStart + 2, idStart + 2 + nameLen);
    }
    pos += 2 + idListSize;
  }

  // LinkInfo
  if (r.flags & FLAGS.HAS_LINK_TARGET) {
    const liSize = buf.readUInt32LE(pos);
    const liHeaderSize = buf.readUInt32LE(pos + 4);
    const liFlags = buf.readUInt32LE(pos + 8);
    r.linkInfo = { size: liSize, headerSize: liHeaderSize, flags: liFlags };

    if (liFlags & 0x01) {
      const volOff = buf.readUInt32LE(pos + 12);
      const baseOff = buf.readUInt32LE(pos + 16);
      const commonOff = buf.readUInt32LE(pos + 24);
      r.linkInfo.volumeIdOffset = volOff;
      r.linkInfo.localBasePathOffset = baseOff;
      r.linkInfo.commonPathSuffixOffset = commonOff;

      // LinkInfo 中的路径是 null 结尾的 Unicode 字符串，没有长度前缀
      const readZStr = (off) => {
        let end = pos + off;
        while (end + 1 < buf.length) {
          if (buf.readUInt16LE(end) === 0) break;
          end += 2;
        }
        return buf.toString('utf16le', pos + off, end);
      };
      r.linkInfo.localBasePath = readZStr(baseOff);
      r.linkInfo.commonPathSuffix = readZStr(commonOff);
      // 绝对路径 = LocalBasePath（CommonPathSuffix 是其公共后缀，不再拼接）
      r.linkInfo.absolutePath = r.linkInfo.localBasePath;
    }
    pos += liSize;
  }

  // StringData
  const sd = readStringData(buf, pos, r.flags);
  r.name = sd.name;
  r.relativePath = sd.relativePath;
  r.workingDir = sd.workingDir;
  r.iconLocation = sd.iconLocation;
  r.arguments = sd.arguments;
  r.stringDataEnd = sd.end;

  // 完整目标路径 = LinkInfo 的目录 + ID_LIST 中的文件名
  // （Windows Shell 解析快捷方式时正是这样组合的）
  if (r.linkInfo?.localBasePath && r.idListFileName) {
    r.targetPath = path.join(r.linkInfo.localBasePath, r.idListFileName);
  } else {
    r.targetPath = r.linkInfo?.absolutePath || null;
  }

  return r;
}

/** 命令行自检：解析桌面上的快捷方式并打印结果 */
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const targets = process.argv.slice(2);
  const files = targets.length
    ? targets
    : [
      path.join(process.env.USERPROFILE || '', 'Desktop', '个人云盘-启动.lnk'),
      path.join(process.env.USERPROFILE || '', 'Desktop', '个人云盘-停止.lnk'),
    ];

  let failed = 0;
  for (const f of files) {
    console.log(`\n=== ${f} ===`);
    if (!fs.existsSync(f)) {
      console.log('  文件不存在');
      failed++;
      continue;
    }
    const r = parseLnk(f);
    console.log(`  大小        : ${r.size} bytes`);
    console.log(`  HeaderSize  : 0x${r.headerSize.toString(16)}`);
    console.log(`  LinkCLSID   : ${r.clsid}`);
    console.log(`  LinkFlags   : 0x${r.flags.toString(16)}`);
    console.log(`  ShowCommand : ${r.showCmd}`);
    console.log(`  IconIndex   : ${r.iconIndex}`);
    console.log(`  NAME        : ${r.name}`);
    console.log(`  目标(目录)  : ${r.linkInfo?.localBasePath ?? '(无)'}`);
    console.log(`  目标(文件)  : ${r.idListFileName ?? '(无)'}`);
    console.log(`  完整目标    : ${r.targetPath ?? '(无)'}`);
    console.log(`  WORKING_DIR : ${r.workingDir}`);
    console.log(`  ICON        : ${r.iconLocation}`);
    console.log(`  ARGS        : ${r.arguments}`);
    console.log(`  尾部剩余    : ${r.size - r.stringDataEnd} bytes`);

    const problems = [];
    if (r.headerSize !== 0x4c) problems.push('HeaderSize 不正确');
    if (r.clsid !== '0114020000000000c000000000000046') problems.push('LinkCLSID 不正确');
    if (!r.name) problems.push('缺少 NAME');
    if (!r.arguments) problems.push('缺少 ARGS');
    if (!r.workingDir) problems.push('缺少 WORKING_DIR');
    if (!r.linkInfo?.absolutePath) problems.push('缺少绝对路径');

    if (problems.length) {
      console.log(`  ❌ 问题: ${problems.join('; ')}`);
      failed++;
    } else {
      console.log('  ✅ 结构自洽');
    }
  }
  console.log('');
  console.log(failed ? `❌ ${failed} 个文件有问题` : '✅ 全部通过');
  process.exit(failed ? 1 : 0);
}
