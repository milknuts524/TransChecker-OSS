import { getLanguage, setLanguage, languages, m, isMessage } from './i18n-core.js';
export { m, joinMessages, localizedTime, getLanguage } from './i18n-core.js';
const preferenceKey = 'transchecker-language';
const texts = new Map();
const attributes = new Map();
export function setText(node, value) {
  const rendered = String(value ?? '');
  node.textContent = rendered;
  if (isMessage(value)) texts.set(node, { value, rendered, textNode: node.firstChild }); else texts.delete(node);
  return value;
}
export const getMessage = node => texts.get(node)?.value ?? node.textContent;
export function setTextAttribute(node, name, value) {
  const rendered = String(value ?? '');
  node.setAttribute(name, rendered);
  if (!attributes.has(node)) attributes.set(node, new Map());
  if (isMessage(value)) attributes.get(node).set(name, { value, rendered }); else attributes.get(node).delete(name);
  return value;
}
export function translatedOption(label, value, defaultSelected = false, selected = false) {
  // A value must stay a data identifier, never a translated display label.
  const option = new Option('', value === undefined ? String(label) : value, defaultSelected, selected);
  setText(option, label);
  return option;
}
function refreshControls() {
  for (const control of document.querySelectorAll('.language-switch')) {
    for (const button of control.querySelectorAll('[data-locale]')) button.setAttribute('aria-pressed', String(button.dataset.locale === getLanguage()));
    const select = control.querySelector('select'); if (select) select.value = getLanguage();
  }
}
export function changeLanguage(code, persist = true) {
  const language = setLanguage(code);
  if (persist) { try { localStorage.setItem(preferenceKey, language); } catch { /* Still switches for this page. */ } }
  document.documentElement.lang = language;
  for (const [node, binding] of texts) {
    // A cleared/replaced status must not reappear when the language changes.
    if (!binding.textNode?.isConnected || binding.textNode.data !== binding.rendered) { texts.delete(node); continue; }
    binding.rendered = String(binding.value); binding.textNode.data = binding.rendered;
  }
  for (const [node, bindings] of attributes) {
    if (!node.isConnected) { attributes.delete(node); continue; }
    for (const [name, binding] of bindings) {
      if (node.getAttribute(name) !== binding.rendered) { bindings.delete(name); continue; }
      binding.rendered = String(binding.value); node.setAttribute(name, binding.rendered);
    }
  }
  refreshControls();
  window.dispatchEvent(new Event('languagechange'));
}
function setup() {
  let preference = 'ja'; try { preference = localStorage.getItem(preferenceKey) ?? 'ja'; } catch { /* Default remains usable. */ }
  setLanguage(preference); document.documentElement.lang = getLanguage();
  for (const node of document.querySelectorAll('[data-i18n]')) setText(node, m(node.dataset.i18n));
  for (const name of ['placeholder', 'aria-label', 'title']) {
    for (const node of document.querySelectorAll(`[data-i18n-${name}]`)) setTextAttribute(node, name, m(node.getAttribute(`data-i18n-${name}`)));
  }
  for (const control of document.querySelectorAll('.language-switch')) {
    if (languages.length > 2) {
      const select = document.createElement('select'); select.setAttribute('aria-label', 'Language');
      select.replaceChildren(...languages.map(language => new Option(language.name, language.code)));
      select.onchange = () => changeLanguage(select.value); control.replaceChildren(select);
    } else {
      control.replaceChildren(...languages.map(language => {
        const button = document.createElement('button'); button.type = 'button'; button.lang = language.code;
        button.dataset.locale = language.code; button.textContent = language.short;
        button.setAttribute('aria-label', `${language.short} ${language.name}`); button.onclick = () => changeLanguage(language.code);
        return button;
      }));
    }
  }
  refreshControls();
  // Drop bindings for removed rows and messages after each DOM update batch.
  // This avoids retaining old dashboard tables during repeated dashboard refreshes.
  new MutationObserver(() => {
    for (const [node, binding] of texts) if (!binding.textNode?.isConnected) texts.delete(node);
    for (const [node] of attributes) if (!node.isConnected) attributes.delete(node);
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('storage', event => { if (event.key === preferenceKey) changeLanguage(event.newValue, false); });
}
setup();
