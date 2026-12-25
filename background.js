importScripts('ExtPay.js', 'zip_builder.js', 'csv_formatter.js', 'pdf-lib.min.js', 'pdf_merger.js', 'summary_page.js');

// ExtensionPayで発行した拡張機能ID（スラッグ）を設定してください
const EXTPAY_EXTENSION_ID = 'amazon-invoice-pro-jp';
const FREE_MONTHLY_LIMIT = 10;

// 初回インストール時に使い方ガイドを自動で開く
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
});

let isCancelled = false;
let isRunning = false;
let activeProgressTabId = null;
let lastRunStatus = null;

const isExtPayConfigured = () =>
  EXTPAY_EXTENSION_ID && EXTPAY_EXTENSION_ID !== 'YOUR_EXTENSIONPAY_ID';

const extpay = isExtPayConfigured() ? ExtPay(EXTPAY_EXTENSION_ID) : null;
if (extpay) {
  extpay.startBackground();
}

// 現在の年月（YYYY-MM）を取得
function getCurrentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// ローカルタイムゾーンでの今日の日付（YYYYMMDD）を取得
function getLocalTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// 月間利用回数を取得
async function getMonthlyUsage() {
  const currentMonth = getCurrentMonthKey();
  return new Promise((resolve) => {
    chrome.storage.local.get(['monthlyUsage'], (res) => {
      const usage = res.monthlyUsage;
      if (usage && usage.month === currentMonth) {
        resolve({ month: currentMonth, count: usage.count || 0 });
      } else {
        const fresh = { month: currentMonth, count: 0 };
        chrome.storage.local.set({ monthlyUsage: fresh }, () => resolve(fresh));
      }
    });
  });
}

// 月間利用回数を加算
async function incrementMonthlyUsage(addedCount) {
  if (!addedCount) return;
  const usage = await getMonthlyUsage();
  const updated = { month: usage.month, count: usage.count + addedCount };
  return new Promise((resolve) => {
    chrome.storage.local.set({ monthlyUsage: updated }, () => resolve(updated));
  });
}

// ローカル開発版（ストア経由でない＝update_urlがない）か判定
const isUnpackedDev = () => !chrome.runtime.getManifest().update_url;

// 課金状態と無料枠残数を取得
async function getLicenseStatus() {
  let isPaid = false;
  const devMode = isUnpackedDev();

  if (devMode) {
    // 開発者モード読み込み時はデフォルトで無制限（切替ボタンで無料枠テストも可）
    const devPro = await new Promise((resolve) => {
      chrome.storage.local.get(['devProMode'], (res) => {
        resolve(res.devProMode === undefined ? true : Boolean(res.devProMode));
      });
    });
    if (devPro) {
      isPaid = true;
    }
  }

  if (!isPaid && extpay) {
    try {
      const user = await extpay.getUser();
      isPaid = Boolean(user && user.paid);
    } catch (err) {
      console.warn('[ExtPay] ユーザー状態取得エラー:', err);
    }
  }

  const usage = await getMonthlyUsage();
  const remaining = isPaid ? Infinity : Math.max(0, FREE_MONTHLY_LIMIT - usage.count);

  return {
    isPaid,
    isConfigured: isExtPayConfigured(),
    isUnpackedDev: devMode,
    monthlyUsed: usage.count,
    monthlyLimit: FREE_MONTHLY_LIMIT,
    remaining: isPaid ? null : remaining
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'GET_LICENSE_STATUS') {
    getLicenseStatus().then((status) => sendResponse(status));
    return true;
  }

  if (message.action === 'OPEN_PAYMENT_PAGE') {
    if (extpay) {
      extpay.openPaymentPage();
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, reason: 'NOT_CONFIGURED' });
    }
    return false;
  }

  if (message.action === 'OPEN_LOGIN_PAGE') {
    if (extpay) {
      extpay.openLoginPage();
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, reason: 'NOT_CONFIGURED' });
    }
    return false;
  }

  if (message.action === 'TOGGLE_DEV_PRO') {
    if (!isUnpackedDev()) {
      sendResponse({ devProMode: false });
      return false;
    }
    chrome.storage.local.get(['devProMode'], (res) => {
      const current = res.devProMode === undefined ? true : Boolean(res.devProMode);
      const next = !current;
      chrome.storage.local.set({ devProMode: next }, () => {
        sendResponse({ devProMode: next });
      });
    });
    return true;
  }

  if (message.action === 'GET_RUN_STATUS') {
    if (isRunning && sender.tab && sender.tab.id) {
      activeProgressTabId = sender.tab.id;
    }
    sendResponse({ isRunning, status: lastRunStatus });
    return false;
  }

  if (message.action === 'START_DOWNLOAD') {
    const sourceTabId = sender.tab ? sender.tab.id : null;
    if (isRunning) {
      notifyProgress(
        sourceTabId,
        0,
        0,
        '別のタブでPDF保存を実行中です。完了または中止後にお試しください。',
        true,
        { __onlyThisTab: true }
      );
      return;
    }
    const { items, exportCsv, csvFormat, zipOutput, mergePdfOutput, includeSummaryCover } = message.payload;
    processPdfQueue(items, exportCsv, sourceTabId, {
      csvFormat: csvFormat || 'standard',
      zipOutput: Boolean(zipOutput),
      mergePdfOutput: Boolean(mergePdfOutput),
      includeSummaryCover: includeSummaryCover !== false
    });
  } else if (message.action === 'CANCEL_DOWNLOAD') {
    isCancelled = true;
  }
});

// content.js へ進捗を通知（処理中にF5リロードしたタブにも自動で引き継ぐ）
function notifyProgress(tabId, current, total, statusText, done = false, extra = {}) {
  const { __onlyThisTab, ...payloadExtra } = extra || {};
  if (!__onlyThisTab) {
    lastRunStatus = done ? null : { current, total, statusText };
  }
  const targetTabId = __onlyThisTab ? tabId : (activeProgressTabId || tabId);
  if (!targetTabId) return;
  chrome.tabs.sendMessage(targetTabId, {
    action: 'PROGRESS_UPDATE',
    current,
    total,
    statusText,
    done,
    ...payloadExtra
  }).catch(() => {
    // タブが閉じられている場合などは無視
  });
}

// タブの読み込み完了を待機（初期 about:blank の完了イベントを除外）
function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('ページ読み込みがタイムアウトしました'));
    }, timeoutMs);

    function listener(updatedTabId, changeInfo, tab) {
      if (
        updatedTabId === tabId &&
        changeInfo.status === 'complete' &&
        tab &&
        tab.url &&
        tab.url !== 'about:blank'
      ) {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Data URL の安全な上限閾値（Base64化後に Chrome の 2MiB Data URL 制限を超えない 1.2MB）
const SAFE_DATA_URL_MAX_BYTES = 1200 * 1024;

// Data URL を使ってファイルを保存
function downloadDataUrl(dataUrl, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url: dataUrl,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(downloadId);
        }
      }
    );
  });
}

// 任意のサイズ（2MB超の大容量結合PDF・ZIP含む）の Uint8Array を安全にファイル保存
async function downloadBinaryBytes(inputBytes, mimeType, filename) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.byteLength <= SAFE_DATA_URL_MAX_BYTES) {
    const dataUrl = `data:${mimeType};base64,${arrayBufferToBase64(bytes)}`;
    return downloadDataUrl(dataUrl, filename);
  }

  // 1.2MB超の大容量データは拡張機能内ヘルパーページの Blob URL 経由で保存（2MB制限回避）
  const token = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const channel = new BroadcastChannel('invoice_blob_downloader');
  let helperTab = null;

  try {
    return await new Promise((resolve, reject) => {
      let payloadSent = false;
      const timer = setTimeout(() => {
        reject(new Error('大容量ファイルの保存処理がタイムアウトしました'));
      }, 120000);

      channel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.token !== token) return;
        if (msg.type === 'READY' && !payloadSent) {
          payloadSent = true;
          channel.postMessage({
            type: 'PAYLOAD',
            token,
            bytes,
            mimeType,
            filename
          });
        } else if (msg.type === 'RESULT') {
          clearTimeout(timer);
          if (msg.ok) {
            resolve(msg.downloadId);
          } else {
            reject(new Error(msg.error || '大容量ファイルの保存に失敗しました'));
          }
        }
      };

      chrome.tabs
        .create({
          url: chrome.runtime.getURL(`downloader.html?token=${encodeURIComponent(token)}`),
          active: false
        })
        .then((tab) => {
          helperTab = tab;
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  } finally {
    try {
      channel.close();
    } catch (_) {}
    if (helperTab && helperTab.id) {
      await chrome.tabs.remove(helperTab.id).catch(() => {});
    }
  }
}

// ArrayBuffer または Uint8Array をスライス境界を守って Base64 文字列へ変換
function arrayBufferToBase64(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Base64文字列を Uint8Array へ変換
function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// UTF-8文字列（BOM付き）を Uint8Array へ変換
function encodeUtf8BomBytes(text) {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const body = new TextEncoder().encode(text);
  const merged = new Uint8Array(bom.length + body.length);
  merged.set(bom, 0);
  merged.set(body, bom.length);
  return merged;
}

// UTF-8文字列（BOM付き）をBase64エンコード
function encodeUtf8BomBase64(text) {
  return arrayBufferToBase64(encodeUtf8BomBytes(text).buffer);
}

// 取得済み注文IDをストレージに保存
async function recordDownloadedOrderIds(newIds) {
  if (!newIds.length) return null;
  return new Promise((resolve) => {
    chrome.storage.local.get(['downloadedOrderIds'], (res) => {
      const existing = Array.isArray(res.downloadedOrderIds) ? res.downloadedOrderIds : [];
      const merged = Array.from(new Set([...existing, ...newIds]));
      chrome.storage.local.set({ downloadedOrderIds: merged }, () => {
        resolve(merged.length);
      });
    });
  });
}

// ポップオーバーHTMLから適格請求書（原本PDF）URLを抽出
async function resolvePopoverInvoiceUrl(popoverUrl) {
  try {
    const res = await fetch(popoverUrl, { credentials: 'include' });
    if (!res.ok) return null;
    const html = await res.text();
    // <a>タグごとに抽出し、「適格請求書 / インボイス」のリンクを最優先
    const anchorMatches = Array.from(
      html.matchAll(/<a[^>]*href=["']([^"']*\/documents\/download\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)
    );
    if (anchorMatches.length > 0) {
      const invoiceAnchor = anchorMatches.find((m) => /適格請求書|インボイス/i.test(m[2]));
      const chosen = invoiceAnchor || anchorMatches[0];
      const rawHref = chosen[1].replace(/&amp;/g, '&');
      return rawHref.startsWith('http') ? rawHref : `https://www.amazon.co.jp${rawHref}`;
    }
    const matches = Array.from(html.matchAll(/href=["']([^"']*\/documents\/download\/[^"']*)["']/gi));
    if (!matches.length) return null;
    const rawHref = matches[0][1].replace(/&amp;/g, '&');
    return rawHref.startsWith('http') ? rawHref : `https://www.amazon.co.jp${rawHref}`;
  } catch (_) {
    return null;
  }
}

// 直接PDFリンク（適格請求書など）をフェッチして保存（zipOutput時はバイト配列を返す）
async function downloadDirectPdf(url, filename, returnBytes = false) {
  const res = await fetch(url, { credentials: 'include' });
  if (res.url && res.url.includes('/ap/signin')) {
    throw new Error('Amazonのログインセッションが切れました。再ログインしてください。');
  }
  if (!res.ok) {
    throw new Error(`PDF取得失敗 (HTTP ${res.status})`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('pdf') && !contentType.includes('octet-stream')) {
    throw new Error('直接PDF以外のレスポンスが返されました');
  }
  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (returnBytes) {
    return bytes;
  }
  await downloadBinaryBytes(bytes, 'application/pdf', filename);
  return true;
}

// タブを使って印刷用ページからPDFを生成・保存（zipOutput時はバイト配列を返す）
async function printTabToPdf(tabId, item, returnBytes = false) {
  const loadPromise = waitForTabComplete(tabId);
  await chrome.tabs.update(tabId, { url: item.url });
  const updatedTab = await loadPromise;

  if (updatedTab.url && updatedTab.url.includes('/ap/signin')) {
    throw new Error('Amazonのログインセッションが切れました。再ログインしてください。');
  }

  await new Promise((r) => setTimeout(r, 800));
  if (isCancelled) return null;

  const pdfResult = await chrome.debugger.sendCommand({ tabId }, 'Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    paperWidth: 8.27,
    paperHeight: 11.69,
    marginTop: 0.4,
    marginBottom: 0.4,
    marginLeft: 0.4,
    marginRight: 0.4
  });

  const bytes = base64ToUint8Array(pdfResult.data);
  if (returnBytes) {
    return bytes;
  }
  await downloadBinaryBytes(bytes, 'application/pdf', item.filename);
  return true;
}

// PDF一括生成メイン処理
async function processPdfQueue(rawItems, exportCsv, sourceTabId, options = {}) {
  const csvFormat = options.csvFormat || 'standard';
  const zipOutput = Boolean(options.zipOutput);
  const mergePdfOutput = Boolean(options.mergePdfOutput);
  const includeSummaryCover = options.includeSummaryCover !== false;
  const collectInMemory = zipOutput || mergePdfOutput;

  isRunning = true;
  isCancelled = false;
  activeProgressTabId = sourceTabId;
  lastRunStatus = { current: 0, total: rawItems.length, statusText: 'PDF保存を開始しています...' };

  let workerTab = null;
  let debuggerAttached = false;
  let successCount = 0;
  const completedItems = [];
  const failedItems = [];
  const collectedEntries = [];

  // ユーザーが誤ってデバッグバーを閉じた場合も状態を追跡できるよう関数直下で定義
  const onWorkerDetach = (source) => {
    if (workerTab && source.tabId === workerTab.id) {
      debuggerAttached = false;
    }
  };
  chrome.debugger.onDetach.addListener(onWorkerDetach);

  try {
    // サーバー側（background）でもライセンス・無料枠を厳密チェック
    const license = await getLicenseStatus();
    if (!license.isPaid && license.remaining <= 0) {
      notifyProgress(
        sourceTabId,
        0,
        rawItems.length,
        `今月の無料枠（${FREE_MONTHLY_LIMIT}件）に達しました。Proプランで無制限になります。`,
        true,
        { licenseStatus: license }
      );
      return;
    }

    const items = license.isPaid ? rawItems : rawItems.slice(0, license.remaining);
    const allowCsv = Boolean(exportCsv && license.isPaid);

    const ensureWorkerTab = async (forceRecreate = false) => {
      if (forceRecreate && workerTab) {
        if (debuggerAttached) {
          await chrome.debugger.detach({ tabId: workerTab.id }).catch(() => {});
          debuggerAttached = false;
        }
        await chrome.tabs.remove(workerTab.id).catch(() => {});
        workerTab = null;
      }
      if (workerTab) {
        const exists = await chrome.tabs.get(workerTab.id).catch(() => null);
        if (!exists) {
          workerTab = null;
          debuggerAttached = false;
        } else if (!debuggerAttached) {
          try {
            await chrome.debugger.attach({ tabId: workerTab.id }, '1.3');
            debuggerAttached = true;
            await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.enable');
            await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.addScriptToEvaluateOnNewDocument', {
              source: 'window.print = function() {};'
            });
          } catch (_) {
            await chrome.tabs.remove(workerTab.id).catch(() => {});
            workerTab = null;
            debuggerAttached = false;
          }
        }
      }
      if (workerTab) return;

      workerTab = await chrome.tabs.create({ url: 'about:blank', active: false });
      await chrome.debugger.attach({ tabId: workerTab.id }, '1.3');
      debuggerAttached = true;
      await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.enable');
      await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.addScriptToEvaluateOnNewDocument', {
        source: 'window.print = function() {};'
      });
    };

    const needsTabPrint = items.some((it) => !it.isDirectPdf);
    if (needsTabPrint) {
      await ensureWorkerTab();
    }

    let sessionExpiredMsg = null;

    for (let i = 0; i < items.length; i++) {
      if (isCancelled) break;

      const item = items[i];
      notifyProgress(
        sourceTabId,
        i,
        items.length,
        `PDF保存中 (${i + 1}/${items.length}): ${item.orderId}`
      );

      let saved = false;

      if (item.popoverUrl && !item.isDirectPdf) {
        const directUrl = await resolvePopoverInvoiceUrl(item.popoverUrl);
        if (directUrl) {
          item.url = directUrl;
          item.isDirectPdf = true;
        }
      }

      if (item.isDirectPdf) {
        try {
          const result = await downloadDirectPdf(item.url, item.filename, collectInMemory);
          // 結合PDFモード時に原本PDFが編集保護（暗号化）等で結合不可なら、個別保存せず印刷生成PDFへ切り替えて1本にまとめる
          if (mergePdfOutput && result instanceof Uint8Array) {
            const mergeable = await canMergePdfBytes(result);
            if (!mergeable) {
              throw new Error('原本PDFが保護付きのため印刷ページPDFへ切り替えて結合します');
            }
          }
          if (collectInMemory && result instanceof Uint8Array) {
            collectedEntries.push({
              orderId: item.orderId,
              name: item.filename.replace(/^Amazon領収書\//, ''),
              fullFilename: item.filename,
              data: result
            });
          }
          saved = true;
          item.pdfType = '原本PDF';
        } catch (err) {
          if (err.message.includes('ログインセッション')) {
            sessionExpiredMsg = err.message;
            break;
          }
          console.warn(`[直接PDF失敗→印刷ページへフォールバック] ${item.orderId}:`, err.message);
          item.url = item.printUrl || `https://www.amazon.co.jp/gp/css/summary/print.html?ie=UTF8&orderID=${item.orderId}`;
          item.isDirectPdf = false;
        }
      }

      if (!saved) {
        // 一時的なネットワークエラー等に備えて最大2回（初回＋リトライ1回）試行
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (isCancelled) break;
          try {
            await ensureWorkerTab(attempt > 1);
            const result = await printTabToPdf(workerTab.id, item, collectInMemory);
            if (result) {
              if (collectInMemory && result instanceof Uint8Array) {
                collectedEntries.push({
                  orderId: item.orderId,
                  name: item.filename.replace(/^Amazon領収書\//, ''),
                  fullFilename: item.filename,
                  data: result
                });
              }
              saved = true;
              item.pdfType = '印刷生成PDF';
            }
            break;
          } catch (err) {
            console.error(`[PDF生成失敗 attempt=${attempt}] ${item.orderId}:`, err);
            if (err.message.includes('ログインセッション')) {
              sessionExpiredMsg = err.message;
              break;
            }
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 1200));
            }
          }
        }
        if (sessionExpiredMsg) break;
      }

      if (saved) {
        successCount++;
        completedItems.push(item);
      } else if (!isCancelled) {
        failedItems.push(item);
      }

      if (i < items.length - 1 && !isCancelled) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    const today = getLocalTodayStr();

    // Proプランのみ会計ソフト別CSV生成
    let csvInfo = null;
    if (!isCancelled && allowCsv && completedItems.length > 0) {
      csvInfo = buildFormattedCsv(completedItems, csvFormat, 'Amazon.co.jp');
    }

    // 結合PDF / ZIP出力 / CSV出力を先に完了させてから無料枠・取得済み履歴を記録する
    let mergedSummaryText = '';
    if (mergePdfOutput && collectedEntries.length > 0) {
      notifyProgress(sourceTabId, items.length, items.length, 'PDFを1つのファイルに結合中...');
      const { mergedBytes: rawMergedBytes, mergedCount, unmergedEntries } = await mergePdfBuffers(collectedEntries);
      let finalMergedBytes = rawMergedBytes;

      // オプションON時は1ページ目に「表紙・合計サマリー表」を自動追加
      if (includeSummaryCover && rawMergedBytes && completedItems.length > 0) {
        try {
          notifyProgress(sourceTabId, items.length, items.length, '表紙・合計サマリーページを作成中...');
          // 直前の印刷ページやCSP・PDFビューア状態の影響を受けないよう真っ新な about:blank タブで生成
          await ensureWorkerTab(true);
          const unmergedOrderIds = unmergedEntries.map((u) => u.orderId).filter(Boolean);
          const coverHtml = buildSummaryCoverHtml({
            items: completedItems,
            vendorName: 'Amazon.co.jp',
            toolName: 'Amazon領収書一括ダウンローダー',
            accentColor: '#FF9900',
            todayStr: today,
            unmergedOrderIds
          });
          const frameTree = await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.getFrameTree');
          const frameId = frameTree && frameTree.frameTree && frameTree.frameTree.frame ? frameTree.frameTree.frame.id : null;
          if (frameId) {
            await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.setDocumentContent', {
              frameId,
              html: coverHtml
            });
            await new Promise((r) => setTimeout(r, 150));
            const coverPdfRes = await chrome.debugger.sendCommand({ tabId: workerTab.id }, 'Page.printToPDF', {
              printBackground: true,
              preferCSSPageSize: true,
              paperWidth: 8.27,
              paperHeight: 11.69,
              marginTop: 0,
              marginBottom: 0,
              marginLeft: 0,
              marginRight: 0
            });
            if (coverPdfRes && coverPdfRes.data) {
              const coverBytes = base64ToUint8Array(coverPdfRes.data);
              const withCover = await mergePdfBuffers([
                { name: '00_表紙サマリー.pdf', data: coverBytes },
                { name: '01_領収書本体.pdf', data: rawMergedBytes }
              ]);
              if (withCover.mergedBytes) {
                finalMergedBytes = withCover.mergedBytes;
              }
            }
          }
        } catch (coverErr) {
          console.warn('[表紙サマリー生成スキップ]:', coverErr);
        }
      }

      if (finalMergedBytes) {
        await downloadBinaryBytes(finalMergedBytes, 'application/pdf', `Amazon領収書/${today}_Amazon領収書まとめ.pdf`);
      }
      // 編集保護付き等で結合できなかったPDFは欠落防止のため個別PDFとしてフォールバック保存
      for (const unmerged of unmergedEntries) {
        const fallbackName = unmerged.fullFilename || `Amazon領収書/${unmerged.name}`;
        await downloadBinaryBytes(unmerged.data, 'application/pdf', fallbackName);
      }
      if (unmergedEntries.length === 0) {
        mergedSummaryText = `完了: ${mergedCount}件を1つのPDFに結合しました`;
      } else if (mergedCount > 0) {
        mergedSummaryText = `完了: ${mergedCount}件を結合PDF、${unmergedEntries.length}件(保護付きPDF)を個別保存しました`;
      } else {
        mergedSummaryText = `完了: 保護付きPDFのため${unmergedEntries.length}件を個別PDFで保存しました`;
      }
      if (csvInfo) {
        await downloadBinaryBytes(
          encodeUtf8BomBytes(csvInfo.csvText),
          'text/csv;charset=utf-8',
          `Amazon領収書/${today}_Amazon領収書_${csvInfo.fileSuffix}.csv`
        );
      }
    } else if (zipOutput && collectedEntries.length > 0) {
      if (csvInfo) {
        collectedEntries.push({
          name: `${today}_Amazon領収書_${csvInfo.fileSuffix}.csv`,
          data: encodeUtf8BomBytes(csvInfo.csvText)
        });
      }
      const zipBytes = buildZipArchive(collectedEntries);
      await downloadBinaryBytes(zipBytes, 'application/zip', `Amazon領収書/${today}_Amazon領収書まとめ.zip`);
    } else if (csvInfo) {
      await downloadBinaryBytes(
        encodeUtf8BomBytes(csvInfo.csvText),
        'text/csv;charset=utf-8',
        `Amazon領収書/${today}_Amazon領収書_${csvInfo.fileSuffix}.csv`
      );
    }

    // 無料プランの場合は月間利用件数を更新
    if (!license.isPaid && successCount > 0) {
      await incrementMonthlyUsage(successCount);
    }

    const historyCount = await recordDownloadedOrderIds(completedItems.map((it) => it.orderId));
    const latestLicense = await getLicenseStatus();

    const finalMsg = sessionExpiredMsg
      ? `${sessionExpiredMsg} (${successCount}件保存済み)`
      : isCancelled
        ? `中止しました (${successCount}/${items.length}件 保存済み)`
        : failedItems.length > 0
          ? `完了: ${successCount}/${items.length}件保存（失敗: ${failedItems.length}件）`
          : mergePdfOutput && mergedSummaryText
            ? mergedSummaryText
            : zipOutput
              ? `完了: ${successCount}件を1つのZIPにまとめました`
              : `完了: ${successCount}/${items.length}件のPDFを保存しました`;

    notifyProgress(sourceTabId, items.length, items.length, finalMsg, true, {
      historyCount,
      licenseStatus: latestLicense,
      failedItems
    });

    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'Amazon領収書一括ダウンローダー',
      message: finalMsg
    });
  } catch (err) {
    console.error('[Amazon領収書PDF] 致命的エラー:', err);
    notifyProgress(sourceTabId, 0, rawItems.length, `エラー: ${err.message}`, true);
  } finally {
    chrome.debugger.onDetach.removeListener(onWorkerDetach);
    if (debuggerAttached && workerTab) {
      try {
        await chrome.debugger.detach({ tabId: workerTab.id });
      } catch (_) {}
    }
    if (workerTab) {
      try {
        await chrome.tabs.remove(workerTab.id);
      } catch (_) {}
    }
    isRunning = false;
    activeProgressTabId = null;
    lastRunStatus = null;
  }
}
