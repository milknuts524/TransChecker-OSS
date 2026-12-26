import { m, setText } from './i18n.js';
const byId = id => document.getElementById(id);
const demoCode = 'TransChecker-Demo-2026';
const roles = [
 ['demo-hq',m('管理者'),m('名簿・出席・移動集計・CSV・担当者管理を確認します。')],
 ['demo-field',m('担当者'),m('氏名なしでQRを発行し、通過地点を記録します。')],
];
async function copy(value) {
  try { await navigator.clipboard.writeText(value); setText(byId('demo-status'), m('コピーしました')); }
  catch { setText(byId('demo-status'), m('コピーできません。表示された文字列を選択してコピーしてください')); }
}
function textElement(tag, value) { const node = document.createElement(tag); setText(node, value); return node; }
try {
  const response = await fetch('/api/demo', { cache: 'no-store' }); if (!response.ok) throw new Error();
  const state = await response.json();
  byId('demo-code').textContent = demoCode; byId('copy-demo-code').onclick = () => copy(demoCode);
  byId('demo-origin').textContent = location.origin;
  setText(byId('demo-status'), m('デモ準備完了：参加者 {0}人', [state.participants.length]));
  byId('demo-roles').replaceChildren(...roles.map(([id, title, description]) => {
    const card = document.createElement('article');
    const link = textElement('a', m('担当者画面を開く')); link.href = '/';
    link.onclick = () => {
      try {
        const training = { id: state.training, name: 'TransChecker Demo Event' };
        const cached = JSON.parse(localStorage.getItem('transchecker-oss-trainings') ?? '[]');
        localStorage.setItem('transchecker-oss-trainings', JSON.stringify([...cached.filter(item => item.id !== state.training), training]));
        localStorage.setItem('transchecker-oss-active-training', state.training);
      } catch { /* Training can also be selected from the staff screen. */ }
    };
    const button = textElement('button', m('IDをコピー')); button.onclick = () => copy(id);
    card.append(textElement('h3', title), textElement('p', description), textElement('code', id), button, link); return card;
  }));
  byId('demo-participants').replaceChildren(...state.participants.map(({ person, label }) => {
    const card = document.createElement('article'), link = document.createElement('a');
    link.href = `/tag#${state.training}:${person}`; link.target = '_blank'; link.rel = 'noopener';
    const qr = window.qrcode(0, 'M'); qr.addData(new URL(link.href, location.href).href); qr.make();
    const image = new Image(); image.src = qr.createDataURL(4, 16); image.alt = ''; // The same link already contains the participant label.
    const button = textElement('button', m('タグIDをコピー')); button.onclick = () => copy(person);
    link.append(image, textElement('span', label)); card.append(link, button); return card;
  }));
} catch { setText(byId('demo-status'), m('デモ情報を取得できません。デモ起動ファイルから開き直してください')); }
