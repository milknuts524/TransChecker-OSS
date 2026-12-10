import { m, joinMessages, localizedTime, setText, setTextAttribute, translatedOption, getMessage } from './i18n.js';
const status = document.getElementById('status');
const container = document.getElementById('tags');
const layout = document.getElementById('layout');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const perSheet = { single: 1, cards: 6, wristband: 10 };
let currentTraining;
let currentEntries = [];

function renderSheets() {
  const mode = layout.value;
  const count = perSheet[mode];
  const sheets = document.createDocumentFragment();
  for (let offset = 0; offset < currentEntries.length; offset += count) {
    const sheet = document.createElement('section');
    sheet.className = 'sheet';
    setTextAttribute(sheet, 'aria-label', m("印刷ページ {0}", [Math.floor(offset / count) + 1]));
    for (const entry of currentEntries.slice(offset, offset + count)) {
      const url = new URL('/tag', location.origin);
      url.hash = currentTraining + ':' + entry.person;
      const qr = window.qrcode(0, 'M');
      // Compact payload leaves larger physical modules on a 27 mm wristband.
      qr.addData(mode === 'wristband' ? `transchecker:v2:${currentTraining}:${entry.person}` : url.href);
      qr.make();
      const card = document.createElement('article');
      const image = new Image();
      setTextAttribute(image, "alt", m("受付用QRコード"));
      image.src = qr.createDataURL(6, 24);
      const details = document.createElement('div');
      details.className = 'tag-details';
      const brand = document.createElement('p');
      brand.className = 'brand';
      setText(brand, 'TransChecker');
      details.append(brand);
      if (entry.label) {
        const label = document.createElement('h2');
        setText(label, entry.label);
        details.append(label);
      }
      const id = document.createElement('p');
      id.className = 'tag-id';
      setText(id, entry.person);
      const link = document.createElement('a');
      link.href = url.href;
      setText(link, url.href);
      details.append(id, link);
      card.append(image, details);
      sheet.append(card);
    }
    sheets.append(sheet);
  }
  container.dataset.layout = mode;
  container.replaceChildren(sheets);
  setText(status, m("{0}人分 ／ A4 {1}ページ", [currentEntries.length, Math.ceil(currentEntries.length / count)]));
  setText(document.getElementById('layout-help'), mode === 'wristband'
    ? m("1本27mm幅、長さ190mm、1ページ10本です。QRは担当者アプリで読み取ります。実寸100%で印刷し、装着に必要な長さと留め方を確認してください。")
    : mode === 'cards' ? m("1ページに6人分の異なるQRを2列×3段で配置します。")
    : m("1ページに1人分のQRを大きく印刷します。"));
}

function render(training, entries) {
  if (!uuid.test(training) || !Array.isArray(entries) || !entries.length
    || entries.some(entry => !entry || !uuid.test(entry.person)
      || (entry.label !== undefined && (typeof entry.label !== 'string' || entry.label.length > 80)))
    || new Set(entries.map(entry => entry.person)).size !== entries.length) throw new Error();
  currentTraining = training;
  currentEntries = entries;
  layout.value = entries.length === 1 ? 'single' : 'cards';
  renderSheets();
  document.getElementById('print-controls').hidden = false;
}
layout.onchange = renderSheets;
document.getElementById('print').onclick = async () => {
  const button = document.getElementById('print');
  button.disabled = true;
  try {
    await Promise.all([...container.querySelectorAll('img')].map(image => image.decode()));
    window.print();
  } catch {
    setText(status, m("QR画像を準備できませんでした。画面を開き直してください"));
  } finally {
    button.disabled = false;
  }
};
try {
  const [training, person, extra] = location.hash.slice(1).split(':');
  if (extra !== undefined) throw new Error();
  if (person) render(training, [{ person }]);
  else if (window.opener) {
    const listener = event => {
      if (event.origin !== location.origin || event.source !== window.opener || event.data?.type !== 'transchecker-print') return;
      try {
        render(event.data.training, event.data.entries);
        window.removeEventListener('message', listener);
      } catch { setText(status, m("印刷データを確認できません")); }
    };
    window.addEventListener('message', listener);
    window.opener.postMessage({ type: 'transchecker-print-ready' }, location.origin);
    setText(status, m("管理画面から印刷データを受け取ります"));
  } else throw new Error();
} catch {
  setText(status, m("有効な参加者QRリンクを開いてください"));
}
