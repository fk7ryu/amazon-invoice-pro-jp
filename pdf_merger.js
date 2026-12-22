/**
 * 複数のPDFバイト配列（Uint8Array）を1つのPDFファイルに結合する共通ヘルパー
 * - 暗号化（編集保護パスワード付き等）されたPDFは pdf-lib で copyPages すると白紙・破損になるため、
 *   unmergedEntries に分離して呼び出し側で個別PDFとして安全にフォールバック保存させる。
 */

function hasPdfHeader(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

// 単一PDFが暗号化なしで結合可能か事前判定（保護付きPDFなら印刷生成PDFへ切り替えるため）
async function canMergePdfBytes(bytes) {
  if (!self.PDFLib || !self.PDFLib.PDFDocument || !hasPdfHeader(bytes)) {
    return false;
  }
  try {
    const doc = await self.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    if (doc.isEncrypted) return false;
    return doc.getPageIndices().length > 0;
  } catch (_) {
    return false;
  }
}

async function mergePdfBuffers(entries) {
  if (!self.PDFLib || !self.PDFLib.PDFDocument) {
    throw new Error('PDF結合ライブラリ(PDFLib)が読み込まれていません');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('結合対象のPDFデータがありません');
  }

  const mergedPdf = await self.PDFLib.PDFDocument.create();
  let mergedCount = 0;
  const unmergedEntries = [];

  for (const entry of entries) {
    if (!entry || !(entry.data instanceof Uint8Array) || entry.data.length === 0) {
      continue;
    }
    try {
      const srcPdf = await self.PDFLib.PDFDocument.load(entry.data, { ignoreEncryption: true });
      // 暗号化ストリームを持つ保護付きPDFは白紙化を防ぐため個別保存へフォールバック
      if (srcPdf.isEncrypted) {
        console.warn(`[PDF結合→保護付きのため個別保存へ切替] ${entry.name || 'unknown'}`);
        unmergedEntries.push(entry);
        continue;
      }
      const pageIndices = srcPdf.getPageIndices();
      if (pageIndices.length === 0) {
        if (hasPdfHeader(entry.data)) unmergedEntries.push(entry);
        continue;
      }

      const copiedPages = await mergedPdf.copyPages(srcPdf, pageIndices);
      for (const page of copiedPages) {
        mergedPdf.addPage(page);
      }
      mergedCount++;
    } catch (err) {
      console.warn(`[PDF結合スキップ→個別保存試行] ${entry.name || 'unknown'}:`, err);
      if (hasPdfHeader(entry.data)) {
        unmergedEntries.push(entry);
      }
    }
  }

  let mergedBytes = null;
  if (mergedCount > 0 && mergedPdf.getPageCount() > 0) {
    mergedBytes = await mergedPdf.save();
  } else if (unmergedEntries.length === 0) {
    throw new Error('有効なPDFページを結合できませんでした');
  }

  return {
    mergedBytes,
    mergedCount,
    unmergedEntries
  };
}
