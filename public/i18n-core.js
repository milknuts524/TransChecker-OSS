import en from './locales/en.js';
export const languages = [
  { code: 'ja', short: 'Jp', name: '日本語', locale: 'ja-JP' },
  { code: 'en', short: 'En', name: 'English', locale: 'en-GB', messages: en },
];
let language = 'ja';
export const getLanguage = () => language;
export function setLanguage(code) {
  language = languages.some(item => item.code === code) ? code : 'ja';
  return language;
}
// Messages retain their key and arguments until displayed. User-entered arguments
// are never looked up as translation keys; stored IDs, names and recorded facts stay intact.
class Message {
  constructor(key, args) { this.key = key; this.args = args; }
  toString() {
    const dictionary = languages.find(item => item.code === language)?.messages;
    const template = dictionary && Object.hasOwn(dictionary, this.key) ? dictionary[this.key] : this.key;
    return template.replace(/\{(\d+)\}/g, (_, index) => String(this.args[index] ?? ''));
  }
  [Symbol.toPrimitive]() { return this.toString(); }
}
class TimeMessage {
  constructor(value) { this.value = value; }
  toString() { return new Date(this.value).toLocaleString(languages.find(item => item.code === language).locale); }
  [Symbol.toPrimitive]() { return this.toString(); }
}
class MessageList {
  constructor(values, separator) { this.values = values; this.separator = separator; }
  toString() { return this.values.map(String).join(String(this.separator)); }
  [Symbol.toPrimitive]() { return this.toString(); }
}
export const m = (key, args = []) => new Message(key, args);
export const localizedTime = value => new TimeMessage(value);
export const joinMessages = (values, separator = ', ') => values.length ? new MessageList(values, separator) : '';
export const isMessage = value => value instanceof Message || value instanceof TimeMessage || value instanceof MessageList;
