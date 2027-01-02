/**
 * fontParser.js
 * 解析 .ttf / .otf / .ttc 字型檔
 * 支援：
 * - TTC (TrueType Collection) 完整解包為獨立字型 buffer
 * - OpenType name 表多語系名稱讀取（優先 nameID 16 -> 1，支援繁中/簡中/日/韓/英等 LCID）
 * - OS/2 ulCodePageRange / ulUnicodeRange 與 name 表語系偵測
 * - 仿 Microsoft Word 的預覽文字（previewText）自動判斷
 * - 保留字重/斜體資訊 (usWeightClass / fsSelection)
 */

export async function parseFontFile(file, uiLang = 'zh-TW') {
  const arrayBuffer = await file.arrayBuffer();
  const view = new DataView(arrayBuffer);
  const magic = readTag(view, 0);

  const fontBuffers =
    magic === 'ttcf' ? extractFontsFromTTC(arrayBuffer) : [arrayBuffer];

  const results = [];

  for (let i = 0; i < fontBuffers.length; i++) {
    const buffer = fontBuffers[i];
    const meta = inspectSingleFont(buffer, uiLang);

    // 建立安全且不重複的 CSS font-family 名稱
    const rawFamily = meta.englishName || meta.displayName || `CustomFont_${i}`;
    const cssFamily = sanitizeCssFamily(rawFamily);

    results.push({
      displayName: meta.displayName || rawFamily, // 清單顯示（例：新細明體）
      englishName: meta.englishName || rawFamily, // 英文家族名（例：PMingLiU）
      cssFamily,                                  // 註冊 FontFace 用名稱
      subfamily: meta.subfamily || 'Regular',     // 字型樣式（例：Regular / Bold）
      weight: meta.weight,                        // 100-900
      isItalic: meta.isItalic,                    // boolean
      script: meta.script,                        // 'zh-Hant' | 'zh-Hans' | 'ja' | 'ko' | 'th' | 'ar' | 'he' | 'cyrl' | 'grek' | 'latin'
      previewText: meta.previewText,              // Word 風格預覽文字
      buffer,                                     // 獨立 TTF/OTF ArrayBuffer
    });
  }

  return results;
}

/**
 * 協助將解析後的字型註冊至瀏覽器 document.fonts，並回傳含安全 Fallback 的 font-family 字串
 */
export async function registerParsedFont(fontMeta) {
  const face = new FontFace(fontMeta.cssFamily, fontMeta.buffer, {
    weight: String(fontMeta.weight || 400),
    style: fontMeta.isItalic ? 'italic' : 'normal',
  });
  await face.load();
  document.fonts.add(face);

  return {
    ...fontMeta,
    cssFontFamilyWithFallback: buildFallbackStack(fontMeta.cssFamily, fontMeta.script),
  };
}

export function buildFallbackStack(primaryFamily, script = 'latin') {
  const quoted = `"${primaryFamily.replace(/"/g, '\\"')}"`;
  const fallbacks = {
    'zh-Hant': `${quoted}, "PMingLiU", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif`,
    'zh-Hans': `${quoted}, "SimSun", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`,
    ja: `${quoted}, "Yu Gothic", "Hiragino Kaku Gothic ProN", "Meiryo", "Noto Sans JP", sans-serif`,
    ko: `${quoted}, "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`,
    th: `${quoted}, "Leelawadee UI", "Thonburi", "Noto Sans Thai", sans-serif`,
    ar: `${quoted}, "Segoe UI", "Geeza Pro", "Noto Sans Arabic", sans-serif`,
    he: `${quoted}, "Segoe UI", "Arial Hebrew", "Noto Sans Hebrew", sans-serif`,
    latin: `${quoted}, "Segoe UI", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif`,
  };
  return fallbacks[script] || fallbacks.latin;
}

/**
 * 將 TTC 集合檔拆解成多個獨立有效的 TTF/OTF ArrayBuffer
 */
function extractFontsFromTTC(ttcBuffer) {
  const srcView = new DataView(ttcBuffer);
  const srcBytes = new Uint8Array(ttcBuffer);
  const numFonts = srcView.getUint32(8, false);
  const buffers = [];

  for (let i = 0; i < numFonts; i++) {
    const fontOffset = srcView.getUint32(12 + i * 4, false);
    const sfntVersion = srcView.getUint32(fontOffset, false);
    const numTables = srcView.getUint16(fontOffset + 4, false);
    const searchRange = srcView.getUint16(fontOffset + 6, false);
    const entrySelector = srcView.getUint16(fontOffset + 8, false);
    const rangeShift = srcView.getUint16(fontOffset + 10, false);

    const tables = [];
    let currentOffset = 12 + numTables * 16;

    for (let t = 0; t < numTables; t++) {
      const recOff = fontOffset + 12 + t * 16;
      const tag = srcView.getUint32(recOff, false);
      const checksum = srcView.getUint32(recOff + 4, false);
      const oldOffset = srcView.getUint32(recOff + 8, false);
      const length = srcView.getUint32(recOff + 12, false);

      // 4-byte 對齊
      const paddedLength = (length + 3) & ~3;
      tables.push({ tag, checksum, oldOffset, length, newOffset: currentOffset });
      currentOffset += paddedLength;
    }

    const outBuffer = new ArrayBuffer(currentOffset);
    const outView = new DataView(outBuffer);
    const outBytes = new Uint8Array(outBuffer);

    outView.setUint32(0, sfntVersion, false);
    outView.setUint16(4, numTables, false);
    outView.setUint16(6, searchRange, false);
    outView.setUint16(8, entrySelector, false);
    outView.setUint16(10, rangeShift, false);

    tables.forEach((tbl, idx) => {
      const recOff = 12 + idx * 16;
      outView.setUint32(recOff, tbl.tag, false);
      outView.setUint32(recOff + 4, tbl.checksum, false);
      outView.setUint32(recOff + 8, tbl.newOffset, false);
      outView.setUint32(recOff + 12, tbl.length, false);
      outBytes.set(
        srcBytes.subarray(tbl.oldOffset, tbl.oldOffset + tbl.length),
        tbl.newOffset
      );
    });

    buffers.push(outBuffer);
  }

  return buffers;
}

/**
 * 讀取單一字型的 name 表與 OS/2 表
 */
function inspectSingleFont(buffer, uiLang) {
  const view = new DataView(buffer);
  const numTables = view.getUint16(4, false);
  const tableMap = {};

  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = readTag(view, off);
    tableMap[tag] = {
      offset: view.getUint32(off + 8, false),
      length: view.getUint32(off + 12, false),
    };
  }

  const names = tableMap.name ? parseNameTable(view, tableMap.name.offset) : [];
  const displayName = pickBestName(names, uiLang, [16, 1]);
  const englishName = pickBestName(names, 'en-US', [16, 1]) || displayName;
  const subfamily = pickBestName(names, uiLang, [17, 2]) || 'Regular';

  let weight = 400;
  let isItalic = /italic|oblique/i.test(subfamily);
  if (tableMap['OS/2'] && tableMap['OS/2'].length >= 64) {
    const off = tableMap['OS/2'].offset;
    weight = view.getUint16(off + 4, false) || 400;
    const fsSelection = view.getUint16(off + 62, false);
    if (fsSelection & 0x01) isItalic = true;
  }

  const { script, previewText } = detectScriptAndPreview(view, tableMap['OS/2'], names);

  return { displayName, englishName, subfamily, weight, isItalic, script, previewText };
}

function parseNameTable(view, offset) {
  const count = view.getUint16(offset + 2, false);
  const stringOffset = offset + view.getUint16(offset + 4, false);
  const utf16Decoder = new TextDecoder('utf-16be');
  const asciiDecoder = new TextDecoder('ascii');
  const records = [];

  for (let i = 0; i < count; i++) {
    const recOff = offset + 6 + i * 12;
    const platformID = view.getUint16(recOff, false);
    const languageID = view.getUint16(recOff + 4, false);
    const nameID = view.getUint16(recOff + 6, false);
    const length = view.getUint16(recOff + 8, false);
    const strOff = stringOffset + view.getUint16(recOff + 10, false);

    if (![1, 2, 16, 17].includes(nameID)) continue;
    if (strOff + length > view.byteLength) continue;

    let value = '';
    if (platformID === 3) {
      value = utf16Decoder.decode(new Uint8Array(view.buffer, strOff, length));
    } else if (platformID === 1 && languageID === 0) {
      value = asciiDecoder.decode(new Uint8Array(view.buffer, strOff, length));
    }

    if (value) {
      records.push({ platformID, languageID, nameID, value: value.trim() });
    }
  }
  return records;
}

function pickBestName(records, uiLang, nameIdPriority = [16, 1]) {
  const lcidPriorityMap = {
    'zh-TW': [0x0404, 0x0c04, 0x1404, 0x0804, 0x0409],
    'zh-HK': [0x0c04, 0x0404, 0x1404, 0x0804, 0x0409],
    'zh-CN': [0x0804, 0x1004, 0x0404, 0x0409],
    'ja-JP': [0x0411, 0x0409],
    'ko-KR': [0x0412, 0x0409],
    'en-US': [0x0409],
  };
  const lcids = lcidPriorityMap[uiLang] || [0x0404, 0x0409];

  for (const nameID of nameIdPriority) {
    for (const lcid of lcids) {
      const hit = records.find(
        (r) => r.platformID === 3 && r.languageID === lcid && r.nameID === nameID
      );
      if (hit) return hit.value;
    }
  }

  for (const nameID of nameIdPriority) {
    const macHit = records.find(
      (r) => r.platformID === 1 && r.languageID === 0 && r.nameID === nameID
    );
    if (macHit) return macHit.value;
  }

  const anyHit = records.find((r) => nameIdPriority.includes(r.nameID));
  return anyHit ? anyHit.value : '';
}

function detectScriptAndPreview(view, os2Table, names) {
  let script = 'latin';

  if (os2Table && os2Table.length >= 60) {
    const off = os2Table.offset;
    const version = view.getUint16(off, false);
    const unicodeRange1 = view.getUint32(off + 42, false);
    const unicodeRange2 = view.getUint32(off + 46, false);

    const hasCJK = (unicodeRange2 & (1 << 27)) !== 0;      // bit 59: CJK Unified Ideographs
    const hasHiragana = (unicodeRange2 & (1 << 17)) !== 0; // bit 49
    const hasHangul = (unicodeRange2 & (1 << 24)) !== 0;   // bit 56
    const hasThai = (unicodeRange1 & (1 << 24)) !== 0;     // bit 24
    const hasArabic = (unicodeRange1 & (1 << 13)) !== 0;   // bit 13
    const hasHebrew = (unicodeRange1 & (1 << 11)) !== 0;   // bit 11
    const hasCyrillic = (unicodeRange1 & (1 << 9)) !== 0;  // bit 9
    const hasGreek = (unicodeRange1 & (1 << 7)) !== 0;     // bit 7

    if (version >= 1 && os2Table.length >= 82) {
      const cp1 = view.getUint32(off + 78, false);
      if (cp1 & (1 << 20)) script = 'zh-Hant';                  // 950 Big5
      else if (cp1 & (1 << 18)) script = 'zh-Hans';             // 936 GBK
      else if (cp1 & (1 << 17)) script = 'ja';                  // 932 Shift-JIS
      else if (cp1 & ((1 << 19) | (1 << 21))) script = 'ko';    // 949/1361 Korean
      else if (cp1 & (1 << 16)) script = 'th';                  // 874 Thai
      else if (cp1 & (1 << 6)) script = 'ar';                   // 1256 Arabic
      else if (cp1 & (1 << 5)) script = 'he';                   // 1255 Hebrew
      else if (hasCJK) {
        if (hasHiragana) script = 'ja';
        else if (hasHangul) script = 'ko';
        else script = 'zh-Hant';
      } else if (hasThai) script = 'th';
      else if (hasArabic) script = 'ar';
      else if (hasHebrew) script = 'he';
      else if (hasCyrillic && !(cp1 & 1)) script = 'cyrl';
      else if (hasGreek && !(cp1 & 1)) script = 'grek';
    } else if (hasCJK) {
      script = hasHiragana ? 'ja' : hasHangul ? 'ko' : 'zh-Hant';
    }
  }

  // Fallback：檢查 name 表是否提供東亞語系名稱
  if (script === 'latin') {
    if (names.some((r) => [0x0404, 0x0c04, 0x1404].includes(r.languageID))) script = 'zh-Hant';
    else if (names.some((r) => [0x0804, 0x1004].includes(r.languageID))) script = 'zh-Hans';
    else if (names.some((r) => r.languageID === 0x0411)) script = 'ja';
    else if (names.some((r) => r.languageID === 0x0412)) script = 'ko';
  }

  const previewMap = {
    'zh-Hant': '範例',
    'zh-Hans': '示例',
    ja: 'あア',
    ko: '가나다',
    th: 'กขค',
    ar: 'أبجد',
    he: 'אבג',
    cyrl: 'АБВ',
    grek: 'ΑΒΓ',
    latin: 'Sample',
  };

  return { script, previewText: previewMap[script] || 'Sample' };
}

function sanitizeCssFamily(name) {
  return name.replace(/["'\\]/g, '').trim() || 'CustomFont';
}

function readTag(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}
